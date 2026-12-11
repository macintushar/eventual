import assert from "node:assert/strict";
import { test } from "node:test";
import {
	Client,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";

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
): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
	const { serveMcp } = await import("#/server/mcp");
	const client = new Client(
		{ name: "eventual-test", version: "1.0.0" },
		{
			versionNegotiation: { mode },
		},
	);
	const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
		fetch: (url, init) => serveMcp(new Request(url, init), balanceOnlyKey),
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
			["getBalances"],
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
			["getBalances"],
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
		["getBalances"],
	);
});
