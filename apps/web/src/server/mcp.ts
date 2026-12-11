import {
	createMcpHandler,
	isLegacyRequest,
	McpServer,
	WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import * as Sentry from "@sentry/tanstackstart-react";
import { z } from "zod";
import type { Ctx } from "#/server/context";
import { enforceOperationScope, keyAllows } from "#/server/http";
import { mcpWireShape } from "#/server/mcp-schema";
import { executeOperation, operations } from "#/server/operations";

const text = (value: unknown) => ({
	content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

export function createMcpServer(ctx: Ctx) {
	const server = Sentry.wrapMcpServerWithSentry(
		new McpServer({ name: "eventual", version: "1.0.0" }),
		// Expense inputs and tool results must never leave the application.
		{ recordInputs: false, recordOutputs: false },
	);
	for (const operation of operations) {
		if (!("mcp" in operation) || !operation.mcp) continue;
		// A key only sees the tools its scopes allow, so an agent never plans
		// around a tool that would refuse it. The handler still checks.
		if (!keyAllows(ctx, operation)) continue;
		server.registerTool(
			operation.mcp.tool,
			{
				description: operation.mcp.description,
				inputSchema: z.object(mcpWireShape(operation.input)),
			},
			async (input) => {
				enforceOperationScope(ctx, operation);
				return text(await executeOperation(operation, ctx, input, "mcp"));
			},
		);
	}
	return server;
}

/**
 * 2025-era clients initialize first and name their version in a header. Each
 * request gets a fresh stateless transport that answers in plain JSON, which
 * is how this endpoint has always answered them.
 */
async function serveLegacy(request: Request, ctx: Ctx) {
	const server = createMcpServer(ctx);
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true,
	});
	await server.connect(transport);
	try {
		return await transport.handleRequest(request);
	} finally {
		await server.close();
	}
}

/**
 * 2026-07-28 clients carry their version and capabilities on every request
 * and skip the handshake.
 */
async function serveModern(request: Request, ctx: Ctx) {
	const handler = createMcpHandler(() => createMcpServer(ctx), {
		legacy: "reject",
	});
	try {
		return await handler.fetch(request);
	} finally {
		await handler.close();
	}
}

/**
 * Serves one MCP request for an authenticated caller, in whichever protocol
 * era the client speaks. Every request gets a fresh server built for this
 * caller's key.
 */
export async function serveMcp(request: Request, ctx: Ctx) {
	return (await isLegacyRequest(request))
		? serveLegacy(request, ctx)
		: serveModern(request, ctx);
}
