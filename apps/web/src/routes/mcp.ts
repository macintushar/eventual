import { createFileRoute } from "@tanstack/react-router";
import type {} from "@tanstack/react-start";
import { buildContext, type Ctx } from "#/server/context";
import { AppError, errorStatus } from "#/server/errors";
import { serveMcp } from "#/server/mcp";
import { captureEvent } from "#/server/telemetry";

const metricMethods = new Set([
	"initialize",
	"notifications/initialized",
	"ping",
	"server/discover",
	"tools/call",
	"tools/list",
]);

function metricMethod(value: unknown) {
	if (typeof value !== "string") return "invalid";
	return metricMethods.has(value) ? value : "other";
}

async function handleMcp(request: Request) {
	const startedAt = performance.now();
	const method = await request
		.clone()
		.json()
		.then((body: unknown) =>
			typeof body === "object" && body !== null && "method" in body
				? metricMethod(body.method)
				: "invalid",
		)
		.catch(() => "invalid");
	let ctx: Ctx;
	try {
		ctx = await buildContext(request);
	} catch (error) {
		captureEvent({
			event: "mcp_request_completed",
			distinctId: "anonymous:mcp",
			anonymous: true,
			properties: {
				method,
				success: false,
				authenticated: false,
				duration_ms: Math.round(performance.now() - startedAt),
			},
		});
		if (error instanceof AppError)
			return Response.json(
				{
					jsonrpc: "2.0",
					id: null,
					error: { code: -32001, message: error.message },
				},
				{ status: errorStatus[error.code] },
			);
		throw error;
	}
	try {
		const response = await serveMcp(request, ctx);
		captureEvent({
			event: "mcp_request_completed",
			distinctId: ctx.user.id,
			properties: {
				method,
				success: response.ok,
				authenticated: true,
				duration_ms: Math.round(performance.now() - startedAt),
			},
		});
		return response;
	} catch (error) {
		captureEvent({
			event: "mcp_request_completed",
			distinctId: ctx.user.id,
			properties: {
				method,
				success: false,
				authenticated: true,
				duration_ms: Math.round(performance.now() - startedAt),
			},
		});
		throw error;
	}
}

export const Route = createFileRoute("/mcp")({
	server: {
		handlers: {
			POST: ({ request }) => handleMcp(request),
		},
	},
});
