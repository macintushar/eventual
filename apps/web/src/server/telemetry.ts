import { PostHog } from "posthog-node";
import { env } from "#/env";
import { getAppLogger } from "#/lib/logging";
import { runInBackground } from "#/server/background";

export const mcpToolNames = [
	"listGroups",
	"listGroupMembers",
	"listExpenses",
	"listExpensePage",
	"listSettlementPage",
	"createExpense",
	"getBalances",
	"addGuest",
	"createGroup",
	"submitFeedback",
] as const;

export type McpToolName = (typeof mcpToolNames)[number];

type MutationAction =
	| "group.create"
	| "group.rename"
	| "group.delete"
	| "group.leave"
	| "member.role"
	| "member.remove"
	| "invitation.create"
	| "invitation.revoke"
	| "invitation.accept"
	| "expense.create"
	| "expense.update"
	| "expense.delete"
	| "share.paid"
	| "settlement.create"
	| "settlement.delete";

type AnalyticsEvent = {
	operation_completed: {
		operation: string;
		surface: "web" | "rest" | "mcp" | "shortcut";
		success: boolean;
		duration_ms: number;
		db_query_count?: number;
		db_duration_ms?: number;
		db_result_rows?: number;
		balance_calculation_ms?: number;
		result_count?: number;
	};
	mcp_request_completed: {
		method: string;
		success: boolean;
		authenticated: boolean;
		duration_ms: number;
	};
	mcp_tool_called: {
		tool_name: McpToolName;
		success: boolean;
		duration_ms: number;
	};
	/** Counts only: the report's text stays in the agent_feedback table. */
	mcp_feedback_submitted: {
		kind: "missing" | "broken" | "confusing" | "idea";
		impact: "blocked" | "worked_around" | "friction";
		tool_name: string | null;
	};
	product_mutation_completed: {
		action: MutationAction;
		surface: "web";
	};
};

let posthog: PostHog | undefined;

function posthogClient() {
	if (!env.POSTHOG_PROJECT_TOKEN) return undefined;
	posthog ??= new PostHog(env.POSTHOG_PROJECT_TOKEN, {
		host: env.POSTHOG_HOST,
		// Vercel functions may stop as soon as the response is returned.
		flushAt: 1,
		flushInterval: 0,
		requestTimeout: 3_000,
		disableGeoip: true,
	});
	return posthog;
}

/**
 * Sends an allow-listed, count-only event. Telemetry is never allowed to fail
 * the product operation it describes.
 */
export function captureEvent<Name extends keyof AnalyticsEvent>(input: {
	event: Name;
	distinctId: string;
	properties: AnalyticsEvent[Name];
	anonymous?: boolean;
}) {
	getAppLogger("telemetry").debug("Analytics event recorded", {
		event: input.event,
		...input.properties,
	});
	const client = posthogClient();
	if (!client) return;
	runInBackground(
		client.captureImmediate({
			distinctId: input.distinctId,
			event: input.event,
			properties: {
				...input.properties,
				environment:
					process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development",
				release:
					process.env.VERCEL_GIT_COMMIT_SHA ??
					process.env.SENTRY_RELEASE ??
					"local",
				...(input.anonymous ? { $process_person_profile: false } : {}),
			},
		}),
		{ component: "posthog", event: input.event },
	);
}
