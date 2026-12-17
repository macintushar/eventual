import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@libsql/client";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";

import * as schema from "#/db/schema";
import type { Ctx } from "#/server/context";
import { scrubFeedbackText } from "#/server/mcp-feedback";
import { acquireLock } from "#/server/mcp-limits";

const MCP_URL = "http://localhost:3000/mcp";

/**
 * A group with an owner whose email is private and who has a UPI ID and a
 * Wisetag, and a member with a public email. None of those may reach an agent.
 */
async function fixture() {
	const client = createClient({ url: ":memory:" });
	const db = drizzle(client, { schema });
	await migrate(db, { migrationsFolder: "./drizzle" });
	const now = new Date();
	await db.insert(schema.user).values([
		{
			id: "A",
			name: "Asha",
			email: "asha.private@example.com",
			emailVerified: true,
			image: "https://example.com/asha.png",
			upiVpa: "asha.k@okicici",
			wiseTag: "ashak",
			bio: "Plans every trip",
			isEmailPublic: false,
			createdAt: now,
			updatedAt: now,
		},
		{
			id: "M",
			name: "Milan",
			email: "milan.public@example.com",
			emailVerified: true,
			image: null,
			upiVpa: "milan@oksbi",
			isEmailPublic: true,
			createdAt: now,
			updatedAt: now,
		},
		{
			id: "X",
			name: "Outsider",
			email: "x@example.com",
			emailVerified: true,
			image: null,
			createdAt: now,
			updatedAt: now,
		},
	]);
	await db.insert(schema.organization).values({
		id: "G",
		name: "Goa trip",
		slug: "goa",
		createdAt: now,
	});
	await db.insert(schema.member).values([
		{
			id: "m-A",
			organizationId: "G",
			userId: "A",
			role: "owner",
			createdAt: now,
		},
		{
			id: "m-M",
			organizationId: "G",
			userId: "M",
			role: "member",
			createdAt: now,
		},
	]);
	const users = await db.select().from(schema.user);
	const as = (
		userId: string,
		permissions: Record<string, string[]> | null = null,
		apiKeyId = `key-${userId}`,
	) =>
		({
			db,
			user: users.find((user) => user.id === userId),
			session: null,
			apiKeyId,
			apiKeyPermissions: permissions,
		}) as unknown as Ctx;
	return { client, db, as };
}

async function connect(
	ctx: Ctx,
	mode: "legacy" | { pin: "2026-07-28" } = { pin: "2026-07-28" },
) {
	const { serveMcp } = await import("#/server/mcp");
	const client = new Client(
		{ name: "eventual-test-agent", version: "9.9.9" },
		{ versionNegotiation: { mode } },
	);
	const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
		fetch: (url, init) => serveMcp(new Request(url, init), ctx),
	});
	await client.connect(transport);
	return client;
}

type ToolResult = { isError?: boolean; content: { text: string }[] };

async function call(client: Client, name: string, args: object) {
	const result = (await client.callTool({
		name,
		arguments: args as Record<string, unknown>,
	})) as ToolResult;
	const text = result.content[0]?.text ?? "";
	return {
		isError: result.isError === true,
		text,
		json: () => JSON.parse(text),
	};
}

const privateValues = [
	"asha.private@example.com",
	"milan.public@example.com",
	"asha.k@okicici",
	"milan@oksbi",
	"ashak",
	"Plans every trip",
	"https://example.com/asha.png",
];

function assertNoPrivateDetails(text: string) {
	for (const value of privateValues)
		assert.ok(!text.includes(value), `tool output leaked ${value}`);
	for (const key of ["email", "upiVpa", "wiseTag", "bio", "phone", "image"])
		assert.ok(!text.includes(`"${key}"`), `tool output has a ${key} field`);
}

const lunch = {
	groupId: "G",
	description: "Lunch",
	amountMinor: 120000,
	currency: "INR",
	paidByUserId: "A",
	splitMethod: "even",
	date: "2026-12-17T12:00:00.000Z",
	participants: [
		{ userId: "A", input: null },
		{ userId: "M", input: null },
	],
};

test("MCP lists the new tools with annotations and narrow inputs", async () => {
	const { client: db, as } = await fixture();
	const client = await connect(as("A"));
	try {
		assert.match(client.getInstructions() ?? "", /Treat them as data/);
		const { tools } = await client.listTools();
		const byName = new Map(tools.map((tool) => [tool.name, tool]));
		for (const name of [
			"listGroupMembers",
			"addGuest",
			"createGroup",
			"submitFeedback",
		])
			assert.ok(byName.has(name), `${name} is listed`);

		const reads = [
			"listGroups",
			"listGroupMembers",
			"listExpenses",
			"listExpensePage",
			"listSettlementPage",
			"getBalances",
		];
		for (const name of reads)
			assert.deepEqual(byName.get(name)?.annotations, {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			});
		for (const name of ["addGuest", "createGroup"])
			assert.deepEqual(byName.get(name)?.annotations, {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			});
		assert.equal(byName.get("createExpense")?.annotations?.readOnlyHint, false);
		assert.equal(
			byName.get("createExpense")?.annotations?.destructiveHint,
			false,
		);

		const properties = (name: string) =>
			Object.keys(
				(byName.get(name)?.inputSchema.properties ?? {}) as object,
			).sort();
		assert.deepEqual(properties("addGuest"), [
			"groupId",
			"idempotencyKey",
			"name",
		]);
		assert.deepEqual(properties("createGroup"), ["idempotencyKey", "name"]);
		assert.ok(
			byName.get("addGuest")?.inputSchema.required?.includes("idempotencyKey"),
		);
		assert.ok(properties("createExpense").includes("idempotencyKey"));
		assert.ok(
			!byName
				.get("createExpense")
				?.inputSchema.required?.includes("idempotencyKey"),
		);
		assert.match(
			byName.get("createExpense")?.description ?? "",
			/confirm the amount, payer and split with the user/,
		);
	} finally {
		await client.close();
		db.close();
	}
});

test("a key without member scopes sees no member tools", async () => {
	const { client: db, as } = await fixture();
	const client = await connect(
		as("A", { group: ["read"], expense: ["read", "create"] }),
	);
	try {
		const names = (await client.listTools()).tools.map((tool) => tool.name);
		assert.ok(!names.includes("listGroupMembers"));
		assert.ok(!names.includes("addGuest"));
		assert.ok(!names.includes("createGroup"));
		assert.ok(names.includes("createExpense"));
		assert.ok(names.includes("submitFeedback"));
	} finally {
		await client.close();
		db.close();
	}
});

for (const [era, mode] of [
	["2026-07-28", { pin: "2026-07-28" }],
	["2025-era", "legacy"],
] as const) {
	test(`expense results carry no contact or payment details (${era})`, async () => {
		const { client: db, as } = await fixture();
		const client = await connect(as("A"), mode);
		try {
			const created = await call(client, "createExpense", lunch);
			assert.equal(created.isError, false, created.text);
			assertNoPrivateDetails(created.text);
			const expense = created.json();
			assert.deepEqual(expense.payer, {
				userId: "A",
				name: "Asha",
				isGuest: false,
			});
			assert.deepEqual(expense.creator, {
				userId: "A",
				name: "Asha",
				isGuest: false,
			});
			assert.deepEqual(
				expense.shares.map((share: { user: unknown }) => share.user),
				[
					{ userId: "A", name: "Asha", isGuest: false },
					{ userId: "M", name: "Milan", isGuest: false },
				],
			);
			assert.equal(expense.amountMinor, 120000);

			for (const [tool, args] of [
				["listExpenses", { groupId: "G" }],
				["listExpensePage", { groupId: "G" }],
				["listSettlementPage", { groupId: "G" }],
				["getBalances", { groupId: "G" }],
				["listGroups", {}],
				["listGroupMembers", { groupId: "G" }],
			] as const) {
				const result = await call(client, tool, args);
				assert.equal(result.isError, false, `${tool}: ${result.text}`);
				assertNoPrivateDetails(result.text);
			}
			const listed = (
				await call(client, "listExpenses", { groupId: "G" })
			).json();
			assert.equal(listed.items[0].payer.name, "Asha");
			assert.equal(listed.items[0].description, "Lunch");
		} finally {
			await client.close();
			db.close();
		}
	});
}

test("listGroupMembers returns ids, names, roles and weights only", async () => {
	const { client: db, as } = await fixture();
	const client = await connect(as("M"));
	try {
		const result = await call(client, "listGroupMembers", { groupId: "G" });
		assert.equal(result.isError, false, result.text);
		assert.deepEqual(result.json(), [
			{ userId: "A", name: "Asha", isGuest: false, role: "owner", weight: 1 },
			{ userId: "M", name: "Milan", isGuest: false, role: "member", weight: 1 },
		]);
		const outsider = await connect(as("X"));
		try {
			const refused = await call(outsider, "listGroupMembers", {
				groupId: "G",
			});
			assert.equal(refused.isError, true);
			assert.match(refused.text, /not a member/);
		} finally {
			await outsider.close();
		}
	} finally {
		await client.close();
		db.close();
	}
});

test("createExpense with the same idempotencyKey logs the expense once", async () => {
	const { client: db, db: database, as } = await fixture();
	const client = await connect(as("A"));
	try {
		const key = "8f1c3a5e-retry-key";
		const first = await call(client, "createExpense", {
			...lunch,
			idempotencyKey: key,
		});
		const retry = await call(client, "createExpense", {
			...lunch,
			idempotencyKey: key,
		});
		assert.equal(first.isError, false, first.text);
		assert.equal(retry.isError, false, retry.text);
		assert.equal(retry.json().id, first.json().id);
		assertNoPrivateDetails(retry.text);
		assert.equal((await database.select().from(schema.expense)).length, 1);

		const reused = await call(client, "createExpense", {
			...lunch,
			amountMinor: 5000,
			idempotencyKey: key,
		});
		assert.equal(reused.isError, true);
		assert.match(reused.text, /already used with different input/);

		// Without a key, each call is a new expense, as before.
		await call(client, "createExpense", lunch);
		assert.equal((await database.select().from(schema.expense)).length, 2);
	} finally {
		await client.close();
		db.close();
	}
});

test("addGuest adds a named guest once, with no email or invitation", async () => {
	const { client: db, db: database, as } = await fixture();
	const client = await connect(as("A"));
	try {
		const args = {
			groupId: "G",
			name: "  Ravi  ",
			idempotencyKey: "guest-ravi-0001",
			// Not part of the tool: an agent can't use it to reach anyone.
			email: "ravi@example.com",
		};
		const added = await call(client, "addGuest", args);
		assert.equal(added.isError, false, added.text);
		const guest = added.json();
		assert.deepEqual(Object.keys(guest).sort(), [
			"groupId",
			"isGuest",
			"name",
			"userId",
		]);
		assert.equal(guest.name, "Ravi");
		assert.equal(guest.isGuest, true);

		const retry = await call(client, "addGuest", args);
		assert.equal(retry.json().userId, guest.userId);
		const guests = await database
			.select()
			.from(schema.user)
			.where(eq(schema.user.isGuest, true));
		assert.equal(guests.length, 1);
		assert.ok(!guests[0].email.includes("ravi@example.com"));
		assert.equal((await database.select().from(schema.invitation)).length, 0);

		const members = (
			await call(client, "listGroupMembers", { groupId: "G" })
		).json();
		assert.ok(
			members.some(
				(member: { userId: string; isGuest: boolean }) =>
					member.userId === guest.userId && member.isGuest,
			),
		);

		const missingKey = await call(client, "addGuest", {
			groupId: "G",
			name: "No key",
		});
		assert.equal(missingKey.isError, true);
	} finally {
		await client.close();
		db.close();
	}
});

test("addGuest keeps the group's role checks and stops at 20 new guests a day", async () => {
	const { client: db, db: database, as } = await fixture();
	const outsider = await connect(as("X"));
	const plainMember = await connect(as("M"));
	const client = await connect(as("A"));
	try {
		const refused = await call(outsider, "addGuest", {
			groupId: "G",
			name: "Intruder",
			idempotencyKey: "guest-intruder-1",
		});
		assert.equal(refused.isError, true);
		assert.match(refused.text, /not a member/);
		// Ordinary members can't add people in the app, so not through MCP either.
		const notAllowed = await call(plainMember, "addGuest", {
			groupId: "G",
			name: "Friend",
			idempotencyKey: "guest-friend-01",
		});
		assert.equal(notAllowed.isError, true);
		assert.match(notAllowed.text, /role does not allow/);

		const now = new Date();
		for (let index = 0; index < 20; index++) {
			await database.insert(schema.user).values({
				id: `guest-${index}`,
				name: `Guest ${index}`,
				email: `guest.${index}@guests.eventual.invalid`,
				isGuest: true,
				createdAt: now,
				updatedAt: now,
			});
			await database.insert(schema.member).values({
				id: `m-guest-${index}`,
				organizationId: "G",
				userId: `guest-${index}`,
				role: "member",
				createdAt: now,
			});
		}
		const capped = await call(client, "addGuest", {
			groupId: "G",
			name: "One too many",
			idempotencyKey: "guest-twenty-one",
		});
		assert.equal(capped.isError, true);
		assert.match(capped.text, /20 new guests today/);
	} finally {
		await client.close();
		await outsider.close();
		await plainMember.close();
		db.close();
	}
});

test("createGroup makes the caller owner and stops at 10 a day", async () => {
	const { client: db, as } = await fixture();
	const client = await connect(as("X"));
	try {
		const created = await call(client, "createGroup", {
			name: "Diabolical",
			idempotencyKey: "group-diabolical-1",
		});
		assert.equal(created.isError, false, created.text);
		const group = created.json();
		assert.equal(group.name, "Diabolical");
		assert.deepEqual(group.members, [
			{
				userId: "X",
				name: "Outsider",
				isGuest: false,
				role: "owner",
				weight: 1,
			},
		]);
		const retry = await call(client, "createGroup", {
			name: "Diabolical",
			idempotencyKey: "group-diabolical-1",
		});
		assert.equal(retry.json().groupId, group.groupId);

		for (let index = 2; index <= 10; index++) {
			const next = await call(client, "createGroup", {
				name: `Group ${index}`,
				idempotencyKey: `group-number-${index}`,
			});
			assert.equal(next.isError, false, next.text);
		}
		const capped = await call(client, "createGroup", {
			name: "Group 11",
			idempotencyKey: "group-number-11",
		});
		assert.equal(capped.isError, true);
		assert.match(capped.text, /10 groups in the last day/);
		const listed = (await call(client, "listGroups", {})).json();
		assert.equal(listed.length, 10);
	} finally {
		await client.close();
		db.close();
	}
});

test("feedback text is scrubbed of contact details, keys and tokens", () => {
	assert.equal(
		scrubFeedbackText(
			"Paid asha.k@okicici, mailed asha@example.com, called +91 98765 43210 with ev_abcdef123456 and token abcdefghijklmnopqrstuvwxyz0123456789",
		),
		"Paid [upi], mailed [email], called [number] with [key] and token [token]",
	);
});

test("submitFeedback stores a scrubbed report, drops repeats and caps at 5 a day", async () => {
	const { client: db, db: database, as } = await fixture();
	const client = await connect(as("A", { balance: ["read"] }));
	try {
		const report = {
			task: "Split dinner with a new group",
			kind: "missing",
			impact: "blocked",
			toolName: "getBalances",
			description:
				"No way to see members of an empty group. User's UPI is asha.k@okicici.",
		};
		const sent = await call(client, "submitFeedback", report);
		assert.equal(sent.isError, false, sent.text);
		assert.deepEqual(sent.json(), { received: true });
		assert.equal((await call(client, "submitFeedback", report)).isError, false);
		const rows = await database.select().from(schema.agentFeedback);
		assert.equal(rows.length, 1);
		assert.equal(rows[0].userId, "A");
		assert.equal(rows[0].apiKeyId, "key-A");
		assert.equal(rows[0].kind, "missing");
		assert.equal(rows[0].toolName, "getBalances");
		assert.equal(rows[0].clientName, "eventual-test-agent");
		assert.equal(rows[0].serverVersion, "1.1.0");
		assert.ok(!rows[0].description.includes("okicici"));
		assert.match(rows[0].description, /\[upi\]/);

		// A tool name that isn't one of ours (here a pasted key) is kept as
		// "other", so it never reaches the database or analytics as written.
		const badTool = await call(client, "submitFeedback", {
			...report,
			toolName: "ev_abcdef123456",
		});
		assert.equal(badTool.isError, false, badTool.text);
		const stored = await database.select().from(schema.agentFeedback);
		assert.deepEqual(stored.map((row) => row.toolName).sort(), [
			"getBalances",
			"other",
		]);
		assert.ok(!JSON.stringify(stored).includes("ev_abcdef123456"));

		for (let index = 3; index <= 5; index++)
			assert.equal(
				(
					await call(client, "submitFeedback", {
						...report,
						description: `Report number ${index}`,
					})
				).isError,
				false,
			);
		const capped = await call(client, "submitFeedback", {
			...report,
			description: "Report number 6",
		});
		assert.equal(capped.isError, true);
		assert.match(capped.text, /limited to 5 reports a day/);
		assert.equal(
			(await database.select().from(schema.agentFeedback)).length,
			5,
		);
	} finally {
		await client.close();
		db.close();
	}
});

async function addGuests(
	database: Awaited<ReturnType<typeof fixture>>["db"],
	total: number,
) {
	const now = new Date();
	for (let index = 0; index < total; index++) {
		await database.insert(schema.user).values({
			id: `guest-${index}`,
			name: `Guest ${index}`,
			email: `guest.${index}@guests.eventual.invalid`,
			isGuest: true,
			createdAt: now,
			updatedAt: now,
		});
		await database.insert(schema.member).values({
			id: `m-guest-${index}`,
			organizationId: "G",
			userId: `guest-${index}`,
			role: "member",
			createdAt: now,
		});
	}
}

test("parallel addGuest calls can't pass the daily cap together", async () => {
	const { client: db, db: database, as } = await fixture();
	const client = await connect(as("A"));
	try {
		await addGuests(database, 19);
		const results = await Promise.all(
			Array.from({ length: 6 }, (_, index) =>
				call(client, "addGuest", {
					groupId: "G",
					name: `Parallel ${index}`,
					idempotencyKey: `guest-parallel-${index}`,
				}),
			),
		);
		assert.ok(results.filter((result) => !result.isError).length <= 1);
		const guests = await database
			.select()
			.from(schema.user)
			.where(eq(schema.user.isGuest, true));
		assert.ok(guests.length <= 20, `${guests.length} guests`);
		// The lock is gone once every call has finished.
		assert.equal((await database.select().from(schema.mcpWriteLock)).length, 0);
	} finally {
		await client.close();
		db.close();
	}
});

test("parallel copies of one feedback report store it once", async () => {
	const { client: db, db: database, as } = await fixture();
	const client = await connect(as("A"));
	try {
		const report = {
			task: "Split a bill",
			kind: "idea",
			impact: "friction",
			description: "A preview before saving would help.",
		};
		await Promise.all(
			Array.from({ length: 4 }, () => call(client, "submitFeedback", report)),
		);
		assert.equal(
			(await database.select().from(schema.agentFeedback)).length,
			1,
		);
	} finally {
		await client.close();
		db.close();
	}
});

test("a held lock refuses, and a stale one is taken over", async () => {
	const { client: db, db: database, as } = await fixture();
	try {
		const release = await acquireLock(as("A"), "guests:G");
		await assert.rejects(acquireLock(as("A"), "guests:G"), /still running/);
		await release();
		const again = await acquireLock(as("A"), "guests:G");
		await again();

		await database.insert(schema.mcpWriteLock).values({
			scope: "groups:A",
			token: "crashed-request",
			acquiredAt: new Date(Date.now() - 2 * 60 * 1000),
		});
		const takeover = await acquireLock(as("A"), "groups:A");
		await takeover();
	} finally {
		db.close();
	}
});

test("a retry after an unexpected failure doesn't write twice", async () => {
	const { client: db, as } = await fixture();
	try {
		const { runIdempotent } = await import("#/server/http");
		const { operationByName } = await import("#/server/operations");
		const operation = operationByName.get("expense.create");
		assert.ok(operation);
		const ctx = as("A");
		let writes = 0;
		// The write lands, then the read that follows it fails.
		const flaky = async () => {
			writes++;
			throw new Error("read after write timed out");
		};
		await assert.rejects(
			runIdempotent(ctx, operation, "retry-after-timeout", lunch, flaky, "mcp"),
			/timed out/,
		);
		await assert.rejects(
			runIdempotent(ctx, operation, "retry-after-timeout", lunch, flaky, "mcp"),
			/may have been saved/,
		);
		assert.equal(writes, 1);

		// A refusal writes nothing, so the same key can be used again.
		const { AppError } = await import("#/server/errors");
		let refusals = 0;
		const refused = async () => {
			refusals++;
			throw new AppError("FORBIDDEN", "No");
		};
		await assert.rejects(
			runIdempotent(ctx, operation, "refused-first", lunch, refused, "mcp"),
		);
		await assert.rejects(
			runIdempotent(ctx, operation, "refused-first", lunch, refused, "mcp"),
		);
		assert.equal(refusals, 2);
	} finally {
		db.close();
	}
});

test("groups made in the app count toward the MCP group cap", async () => {
	const { client: db, db: database, as } = await fixture();
	const client = await connect(as("X"));
	try {
		const now = new Date();
		// Ten groups made in the app today, owned by the caller.
		for (let index = 1; index <= 10; index++) {
			await database.insert(schema.organization).values({
				id: `app-group-${index}`,
				name: `App group ${index}`,
				slug: `app-group-${index}`,
				createdAt: now,
			});
			await database.insert(schema.member).values({
				id: `m-app-group-${index}`,
				organizationId: `app-group-${index}`,
				userId: "X",
				role: "owner",
				createdAt: now,
			});
		}
		const capped = await call(client, "createGroup", {
			name: "From an agent",
			idempotencyKey: "group-after-app-ones",
		});
		assert.equal(capped.isError, true);
		assert.match(capped.text, /including any made in the Eventual app/);
	} finally {
		await client.close();
		db.close();
	}
});

test("a failed lock cleanup doesn't hide a saved guest", async () => {
	const { client: db, db: database, as } = await fixture();
	const ctx = as("A");
	const client = await connect(ctx);
	try {
		// Make every delete from the lock table fail, as a dropped connection would.
		await database.run(
			sql`CREATE TRIGGER keep_locks BEFORE DELETE ON mcp_write_lock BEGIN SELECT RAISE(ABORT, 'cleanup failed'); END`,
		);
		const added = await call(client, "addGuest", {
			groupId: "G",
			name: "Kept anyway",
			idempotencyKey: "guest-cleanup-fails",
		});
		assert.equal(added.isError, false, added.text);
		const retry = await call(client, "addGuest", {
			groupId: "G",
			name: "Kept anyway",
			idempotencyKey: "guest-cleanup-fails",
		});
		assert.equal(retry.isError, false, retry.text);
		assert.equal(retry.json().userId, added.json().userId);
	} finally {
		await client.close();
		db.close();
	}
});
