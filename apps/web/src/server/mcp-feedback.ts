/**
 * `submitFeedback`: how an agent tells us a tool was missing, broken or in
 * the way. Modelled on Sentry's agent feedback tool: a short structured
 * report, scrubbed on the server, capped per day. It stores no expense data,
 * and the report is agent-written text, so it is kept as data and never fed
 * to a model that can write.
 */
import { createHash } from "node:crypto";
import { and, count, eq, gte, isNull } from "drizzle-orm";
import { z } from "zod";
import { agentFeedback } from "#/db/schema";
import type { Ctx } from "#/server/context";
import { AppError } from "#/server/errors";
import { acquireLock, DAY_MS } from "#/server/mcp-limits";
import { id } from "#/server/services/shared";
import { captureEvent, mcpToolNames } from "#/server/telemetry";

export const FEEDBACK_PER_DAY = 5;

export const feedbackKinds = [
	"missing",
	"broken",
	"confusing",
	"idea",
] as const;
export const feedbackImpacts = [
	"blocked",
	"worked_around",
	"friction",
] as const;

export const feedbackInput = z.object({
	task: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.describe(
			"What you were trying to do, in a few words. No names, amounts or personal details.",
		),
	kind: z
		.enum(feedbackKinds)
		.describe(
			"missing: no tool for it. broken: a tool failed. confusing: a tool's input or result was unclear. idea: anything else.",
		),
	impact: z.enum(feedbackImpacts).describe("How much it got in your way."),
	toolName: z
		.string()
		.trim()
		.max(64)
		.optional()
		.describe(
			"The Eventual tool involved, if any. Anything that isn't one of this server's tools is recorded as other.",
		),
	description: z
		.string()
		.trim()
		.min(1)
		.max(1000)
		.describe(
			"What happened and what would have helped. No names, amounts, emails, phone numbers or other personal details.",
		),
});

export type FeedbackInput = z.infer<typeof feedbackInput>;

export const feedbackDescription =
	"Tell the Eventual team that a tool was missing, failed or got in your way. Call it at most once per task, only when that happened, and never include names, amounts or anyone's personal details.";

const redactions: [RegExp, string][] = [
	[/\bev_[A-Za-z0-9_-]{6,}/g, "[key]"],
	[/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
	// A UPI ID is a handle and a bank suffix with no dot: name@okicici.
	[/[A-Za-z0-9._-]{2,256}@[A-Za-z]{2,64}\b/g, "[upi]"],
	// Bearer tokens, session ids and other long opaque strings.
	[/\b[A-Za-z0-9_-]{32,}\b/g, "[token]"],
	[/\+?\d[\d ().-]{7,}\d/g, "[number]"],
];

/** Removes keys, emails, UPI IDs, phone numbers and long tokens. */
// Keeps tabs, newlines and carriage returns; drops other control characters.
function isPrintable(char: string) {
	const code = char.charCodeAt(0);
	return (
		code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)
	);
}

export function scrubFeedbackText(text: string) {
	return redactions
		.reduce((value, [pattern, label]) => value.replace(pattern, label), text)
		.split("")
		.filter(isPrintable)
		.join("")
		.trim();
}

const clean = (value: unknown, max: number) =>
	typeof value === "string" && value.trim()
		? scrubFeedbackText(value).slice(0, max)
		: null;

/**
 * Only this server's own tool names are kept. Anything else, which could be a
 * pasted key or a sentence, becomes "other" before it is stored or counted.
 */
export function knownTool(name: string | undefined) {
	if (!name) return null;
	return (mcpToolNames as readonly string[]).includes(name) ? name : "other";
}

export type FeedbackClient = { name?: unknown; version?: unknown } | undefined;

type Report = {
	task: string;
	kind: FeedbackInput["kind"];
	impact: FeedbackInput["impact"];
	toolName: string | null;
	description: string;
};

/** Stores the report unless it repeats one or the key is over its cap. */
async function storeFeedback(
	ctx: Ctx,
	report: Report,
	contentHash: string,
	meta: { client: FeedbackClient; serverVersion: string },
) {
	const since = new Date(Date.now() - DAY_MS);
	const mine = and(
		eq(agentFeedback.userId, ctx.user.id),
		gte(agentFeedback.createdAt, since),
	);
	// An exact repeat says nothing new, so it is dropped without counting.
	const repeat = await ctx.db.query.agentFeedback.findFirst({
		where: and(mine, eq(agentFeedback.contentHash, contentHash)),
		columns: { id: true },
	});
	if (repeat) return false;
	const [row] = await ctx.db
		.select({ total: count() })
		.from(agentFeedback)
		.where(
			and(
				mine,
				ctx.apiKeyId
					? eq(agentFeedback.apiKeyId, ctx.apiKeyId)
					: isNull(agentFeedback.apiKeyId),
			),
		);
	if ((row?.total ?? 0) >= FEEDBACK_PER_DAY)
		throw new AppError(
			"RATE_LIMITED",
			`Feedback is limited to ${FEEDBACK_PER_DAY} reports a day. Thanks, the earlier ones were received.`,
		);
	await ctx.db.insert(agentFeedback).values({
		id: id(),
		userId: ctx.user.id,
		apiKeyId: ctx.apiKeyId,
		...report,
		clientName: clean(meta.client?.name, 100),
		clientVersion: clean(meta.client?.version, 50),
		serverVersion: meta.serverVersion,
		contentHash,
		createdAt: new Date(),
	});
	return true;
}

export async function submitFeedback(
	ctx: Ctx,
	input: FeedbackInput,
	meta: { client: FeedbackClient; serverVersion: string },
) {
	const report = {
		task: scrubFeedbackText(input.task),
		kind: input.kind,
		impact: input.impact,
		toolName: knownTool(input.toolName),
		description: scrubFeedbackText(input.description),
	};
	const contentHash = createHash("sha256")
		.update(JSON.stringify(report))
		.digest("hex");
	// The repeat check, the count and the insert run under one lock per
	// user, so parallel copies can't all pass the same check.
	const release = await acquireLock(ctx, `feedback:${ctx.user.id}`);
	let stored: boolean;
	try {
		stored = await storeFeedback(ctx, report, contentHash, meta);
	} finally {
		await release();
	}
	if (!stored) return { received: true };
	// Analytics get the counts only; the text stays in the database.
	captureEvent({
		event: "mcp_feedback_submitted",
		distinctId: ctx.user.id,
		properties: {
			kind: report.kind,
			impact: report.impact,
			tool_name: report.toolName,
		},
	});
	return { received: true };
}
