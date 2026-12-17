/**
 * Daily caps on what an agent can create through MCP, so a looping or
 * misled agent can't fill a group with fake guests or spin up groups. The app
 * and REST API are unaffected. Idempotent retries replay the first result
 * without counting again.
 *
 * Each cap holds a lock on its scope from the count until the write has
 * finished, so parallel calls are counted one after another instead of all
 * passing the same count.
 */
import { randomUUID } from "node:crypto";
import { and, count, eq, gte, lt } from "drizzle-orm";
import { mcpWriteLock, member, organization, user } from "#/db/schema";
import type { Ctx } from "#/server/context";
import { reportError } from "#/server/error-reporting";
import { AppError } from "#/server/errors";
import { membership } from "#/server/services/shared";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const LOCK_STALE_MS = 60 * 1000;
export const MCP_GUESTS_PER_GROUP_PER_DAY = 20;
export const MCP_GROUPS_PER_USER_PER_DAY = 10;

const since = () => new Date(Date.now() - DAY_MS);

export type Release = () => Promise<void>;

/**
 * Takes the lock for a scope, or refuses with CONFLICT while another call
 * holds it. A lock older than a minute belongs to a request that died, so it
 * is taken over.
 */
export async function acquireLock(ctx: Ctx, scope: string): Promise<Release> {
	const token = randomUUID();
	const now = new Date();
	const taken = await ctx.db
		.insert(mcpWriteLock)
		.values({ scope, token, acquiredAt: now })
		.onConflictDoUpdate({
			target: mcpWriteLock.scope,
			set: { token, acquiredAt: now },
			setWhere: lt(
				mcpWriteLock.acquiredAt,
				new Date(now.getTime() - LOCK_STALE_MS),
			),
		})
		.returning({ token: mcpWriteLock.token });
	if (taken[0]?.token !== token)
		throw new AppError(
			"CONFLICT",
			"Another call like this one is still running. Wait a moment and try again with the same idempotencyKey.",
		);
	// Letting go never fails the call: the write it guarded has already
	// happened, and a lock left behind goes stale after a minute.
	return async () => {
		try {
			await ctx.db
				.delete(mcpWriteLock)
				.where(
					and(eq(mcpWriteLock.scope, scope), eq(mcpWriteLock.token, token)),
				);
		} catch (error) {
			reportError(error, { surface: "mcp", lockScope: scope.split(":")[0] });
		}
	};
}

/** Runs a check while holding the scope's lock; on a refusal, lets go. */
async function lockedCheck(
	ctx: Ctx,
	scope: string,
	check: () => Promise<void>,
): Promise<Release> {
	const release = await acquireLock(ctx, scope);
	try {
		await check();
	} catch (error) {
		await release();
		throw error;
	}
	return release;
}

/** Guests who joined this group in the last day, by any route. */
export async function assertGuestAllowance(ctx: Ctx, groupId: string) {
	// Only members learn anything about a group, even its guest count.
	await membership(ctx, groupId);
	return lockedCheck(ctx, `guests:${groupId}`, async () => {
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
	});
}

/**
 * Groups the caller created (and so owns) in the last day, by any route, as
 * the guest cap counts guests. Agents can't then add groups on top of a busy
 * day in the app; the app itself is never capped.
 */
export async function assertGroupAllowance(ctx: Ctx) {
	return lockedCheck(ctx, `groups:${ctx.user.id}`, async () => {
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
				`You've created ${MCP_GROUPS_PER_USER_PER_DAY} groups in the last day, including any made in the Eventual app. Create more in the app, or try again tomorrow.`,
			);
	});
}

/**
 * Checks to run before a tool's operation, keyed by tool name. Each returns
 * a release to call once the write has finished, whether or not it worked.
 */
export const toolLimits: Record<
	string,
	(ctx: Ctx, input: Record<string, unknown>) => Promise<Release>
> = {
	addGuest: (ctx, input) => assertGuestAllowance(ctx, String(input.groupId)),
	createGroup: (ctx) => assertGroupAllowance(ctx),
};
