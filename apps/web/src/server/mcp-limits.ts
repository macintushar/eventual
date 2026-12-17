/**
 * Daily caps on what an agent can create through MCP, so a looping or
 * misled agent can't fill a group with fake guests or spin up groups. The app
 * and REST API are unaffected. Idempotent retries replay the first result
 * without counting again.
 */
import { and, count, eq, gte } from "drizzle-orm";
import { member, organization, user } from "#/db/schema";
import type { Ctx } from "#/server/context";
import { AppError } from "#/server/errors";
import { membership } from "#/server/services/shared";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const MCP_GUESTS_PER_GROUP_PER_DAY = 20;
export const MCP_GROUPS_PER_USER_PER_DAY = 10;

const since = () => new Date(Date.now() - DAY_MS);

/** Guests who joined this group in the last day, by any route. */
export async function assertGuestAllowance(ctx: Ctx, groupId: string) {
	// Only members learn anything about a group, even its guest count.
	await membership(ctx, groupId);
	const [row] = await ctx.db
		.select({ total: count() })
		.from(member)
		.innerJoin(user, eq(member.userId, user.id))
		.where(
			and(
				eq(member.organizationId, groupId),
				eq(user.isGuest, true),
				gte(member.createdAt, since()),
			),
		);
	if ((row?.total ?? 0) >= MCP_GUESTS_PER_GROUP_PER_DAY)
		throw new AppError(
			"RATE_LIMITED",
			`This group already has ${MCP_GUESTS_PER_GROUP_PER_DAY} new guests today. Add more in the Eventual app, or try again tomorrow.`,
		);
}

/** Groups the caller created (and so owns) in the last day. */
export async function assertGroupAllowance(ctx: Ctx) {
	const [row] = await ctx.db
		.select({ total: count() })
		.from(organization)
		.innerJoin(member, eq(member.organizationId, organization.id))
		.where(
			and(
				eq(member.userId, ctx.user.id),
				eq(member.role, "owner"),
				gte(organization.createdAt, since()),
			),
		);
	if ((row?.total ?? 0) >= MCP_GROUPS_PER_USER_PER_DAY)
		throw new AppError(
			"RATE_LIMITED",
			`You've created ${MCP_GROUPS_PER_USER_PER_DAY} groups today through MCP. Create more in the Eventual app, or try again tomorrow.`,
		);
}

/** Checks to run before a tool's operation, keyed by tool name. */
export const toolLimits: Record<
	string,
	(ctx: Ctx, input: Record<string, unknown>) => Promise<void>
> = {
	addGuest: (ctx, input) => assertGuestAllowance(ctx, String(input.groupId)),
	createGroup: (ctx) => assertGroupAllowance(ctx),
};
