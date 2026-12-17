import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@libsql/client";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";

import * as schema from "#/db/schema";
import type { Ctx } from "#/server/context";

const MCP_URL = "http://localhost:3000/mcp";

/** An API key that may only read balances, so it should see one tool. */
const balanceOnlyKey = {
	db: null,
	user: { id: "user-1" },
	session: null,
	apiKeyId: "key-1",
	apiKeyPermissions: { balance: ["read"] },
} as unknown as Ctx;

async function connect(
	mode: "legacy" | "auto" | { pin: "2026-07-28" },
	ctx: Ctx = balanceOnlyKey,
): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
	const { serveMcp } = await import("#/server/mcp");
	const client = new Client(
		{ name: "eventual-test", version: "1.0.0" },
		{
			versionNegotiation: { mode },
		},
	);
	const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
		fetch: (url, init) => serveMcp(new Request(url, init), ctx),
	});
	await client.connect(transport);
	return { client, transport };
}

test("MCP serves 2026-07-28 clients without a handshake", async () => {
	const { client } = await connect({ pin: "2026-07-28" });
	try {
		assert.equal(client.getNegotiatedProtocolVersion(), "2026-07-28");
		const { tools } = await client.listTools();
		assert.deepEqual(
			tools.map((tool) => tool.name),
			["getBalances", "submitFeedback"],
		);
	} finally {
		await client.close();
	}
});

test("MCP lets a dual-era client settle on 2026-07-28", async () => {
	const { client } = await connect("auto");
	try {
		assert.equal(client.getNegotiatedProtocolVersion(), "2026-07-28");
	} finally {
		await client.close();
	}
});

test("MCP still serves 2025-era clients that initialize first", async () => {
	const { client } = await connect("legacy");
	try {
		assert.equal(client.getNegotiatedProtocolVersion(), "2025-11-25");
		const { tools } = await client.listTools();
		assert.deepEqual(
			tools.map((tool) => tool.name),
			["getBalances", "submitFeedback"],
		);
	} finally {
		await client.close();
	}
});

test("MCP answers a bare tools/list as JSON, as it did before", async () => {
	const { serveMcp } = await import("#/server/mcp");
	const response = await serveMcp(
		new Request(MCP_URL, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		}),
		balanceOnlyKey,
	);
	assert.equal(response.status, 200);
	const body = await response.json();
	assert.deepEqual(
		body.result.tools.map((tool: { name: string }) => tool.name),
		["getBalances", "submitFeedback"],
	);
});

/** A real database with one group, and a key that may only read groups. */
async function groupReader() {
	const client = createClient({ url: ":memory:" });
	const db = drizzle(client, { schema });
	await migrate(db, { migrationsFolder: "./drizzle" });
	const now = new Date();
	await db.insert(schema.user).values({
		id: "A",
		name: "A",
		email: "a@test.invalid",
		emailVerified: true,
		image: null,
		createdAt: now,
		updatedAt: now,
	});
	await db.insert(schema.organization).values({
		id: "G1",
		name: "Hill station trip",
		slug: "g1",
		createdAt: now,
	});
	await db.insert(schema.member).values({
		id: "member-G1-A",
		organizationId: "G1",
		userId: "A",
		role: "owner",
		createdAt: now,
	});
	const [user] = await db.select().from(schema.user);
	const ctx = {
		db,
		user,
		session: null,
		apiKeyId: "key-2",
		apiKeyPermissions: { group: ["read"] },
	} as unknown as Ctx;
	return { client, ctx };
}

for (const [era, mode] of [
	["2026-07-28", { pin: "2026-07-28" }],
	["2025-era", "legacy"],
] as const) {
	test(`MCP runs a tool for a ${era} client and returns its result`, async () => {
		const db = await groupReader();
		const { client } = await connect(mode, db.ctx);
		try {
			const result = await client.callTool({
				name: "listGroups",
				arguments: {},
			});
			assert.notEqual(result.isError, true);
			const [content] = result.content as { type: string; text: string }[];
			assert.equal(content.type, "text");
			const groups = JSON.parse(content.text) as { id: string; name: string }[];
			assert.deepEqual(
				groups.map((group) => [group.id, group.name]),
				[["G1", "Hill station trip"]],
			);
		} finally {
			await client.close();
			db.client.close();
		}
	});
}
