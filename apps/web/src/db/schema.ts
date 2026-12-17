import { activityTypes } from "@eventual/schemas/outputs";
import { relations, sql } from "drizzle-orm";
import {
	check,
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	unique,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const user = sqliteTable("user", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	email: text("email").notNull().unique(),
	emailVerified: integer("email_verified", { mode: "boolean" })
		.default(false)
		.notNull(),
	image: text("image"),
	/** UPI virtual payment address, like `name@okbank`. Stored lowercase. */
	upiVpa: text("upi_vpa"),
	/** Wise handle without the leading `@`. */
	wiseTag: text("wise_tag"),
	/**
	 * A short public note, shown on the member's profile. There is no private
	 * bio: the field's description says so before anyone writes one.
	 */
	bio: text("bio"),
	/**
	 * Whether a member's email appears on their profile. Defaults on because
	 * email has always been visible to the rest of a group; the phone number
	 * follows the same default so one toggle means the same thing for both.
	 */
	isEmailPublic: integer("is_email_public", { mode: "boolean" })
		.default(true)
		.notNull(),
	isPhonePublic: integer("is_phone_public", { mode: "boolean" })
		.default(true)
		.notNull(),
	isGuest: integer("is_guest", { mode: "boolean" }).default(false).notNull(),
	claimedAt: integer("claimed_at", { mode: "timestamp_ms" }),
	emailReminders: integer("email_reminders", { mode: "boolean" })
		.default(true)
		.notNull(),
	createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
	updatedAt: integer("updated_at", { mode: "timestamp_ms" })
		.$onUpdate(() => new Date())
		.notNull(),
});

export const session = sqliteTable(
	"session",
	{
		id: text("id").primaryKey(),
		expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
		token: text("token").notNull().unique(),
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.$onUpdate(() => new Date())
			.notNull(),
		ipAddress: text("ip_address"),
		userAgent: text("user_agent"),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		activeOrganizationId: text("active_organization_id"),
	},
	(table) => [index("session_userId_idx").on(table.userId)],
);

export const account = sqliteTable(
	"account",
	{
		id: text("id").primaryKey(),
		accountId: text("account_id").notNull(),
		providerId: text("provider_id").notNull(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		accessToken: text("access_token"),
		refreshToken: text("refresh_token"),
		idToken: text("id_token"),
		accessTokenExpiresAt: integer("access_token_expires_at", {
			mode: "timestamp_ms",
		}),
		refreshTokenExpiresAt: integer("refresh_token_expires_at", {
			mode: "timestamp_ms",
		}),
		scope: text("scope"),
		password: text("password"),
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [index("account_userId_idx").on(table.userId)],
);

export const verification = sqliteTable(
	"verification",
	{
		id: text("id").primaryKey(),
		identifier: text("identifier").notNull(),
		value: text("value").notNull(),
		expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" })
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [index("verification_identifier_idx").on(table.identifier)],
);

/** Better Auth rate-limit counters, shared across serverless instances. */
export const rateLimit = sqliteTable("rate_limit", {
	id: text("id").primaryKey(),
	key: text("key").notNull().unique(),
	count: integer("count").notNull(),
	lastRequest: integer("last_request").notNull(),
});

export const organization = sqliteTable(
	"organization",
	{
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		slug: text("slug").notNull().unique(),
		logo: text("logo"),
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
		metadata: text("metadata"),
		archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
	},
	(table) => [uniqueIndex("organization_slug_uidx").on(table.slug)],
);

export const member = sqliteTable(
	"member",
	{
		id: text("id").primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		role: text("role").default("member").notNull(),
		weight: integer("weight").default(1).notNull(),
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
	},
	(table) => [
		index("member_organizationId_idx").on(table.organizationId),
		index("member_userId_idx").on(table.userId),
		uniqueIndex("member_organization_user_unique").on(
			table.organizationId,
			table.userId,
		),
		check("member_weight_positive", sql`${table.weight} > 0`),
	],
);

export const invitation = sqliteTable(
	"invitation",
	{
		id: text("id").primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		email: text("email").notNull(),
		role: text("role"),
		status: text("status").default("pending").notNull(),
		expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
		inviterId: text("inviter_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/**
		 * The guest this invitation stands in for. The real address lives here,
		 * never on the guest, and accepting merges the guest into the account.
		 */
		guestUserId: text("guest_user_id").references(() => user.id, {
			onDelete: "set null",
		}),
	},
	(table) => [
		index("invitation_organizationId_idx").on(table.organizationId),
		index("invitation_email_idx").on(table.email),
		index("invitation_guestUserId_idx").on(table.guestUserId),
	],
);

export const apikey = sqliteTable(
	"apikey",
	{
		id: text("id").primaryKey(),
		configId: text("config_id").default("default").notNull(),
		name: text("name"),
		start: text("start"),
		prefix: text("prefix"),
		key: text("key").notNull(),
		referenceId: text("reference_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		refillInterval: integer("refill_interval"),
		refillAmount: integer("refill_amount"),
		lastRefillAt: integer("last_refill_at", { mode: "timestamp_ms" }),
		enabled: integer("enabled", { mode: "boolean" }).default(true),
		rateLimitEnabled: integer("rate_limit_enabled", {
			mode: "boolean",
		}).default(true),
		rateLimitTimeWindow: integer("rate_limit_time_window"),
		rateLimitMax: integer("rate_limit_max"),
		requestCount: integer("request_count").default(0),
		remaining: integer("remaining"),
		lastRequest: integer("last_request", { mode: "timestamp_ms" }),
		expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
		permissions: text("permissions"),
		metadata: text("metadata"),
	},
	(table) => [
		index("apikey_referenceId_idx").on(table.referenceId),
		index("apikey_configId_idx").on(table.configId),
		index("apikey_key_idx").on(table.key),
	],
);

export const userRelations = relations(user, ({ many }) => ({
	sessions: many(session),
	accounts: many(account),
	members: many(member),
	invitations: many(invitation),
	apiKeys: many(apikey),
	expenseShares: many(expenseShare),
	activities: many(activity),
}));

export const apikeyRelations = relations(apikey, ({ one }) => ({
	user: one(user, {
		fields: [apikey.referenceId],
		references: [user.id],
	}),
}));

export const sessionRelations = relations(session, ({ one }) => ({
	user: one(user, {
		fields: [session.userId],
		references: [user.id],
	}),
}));

export const accountRelations = relations(account, ({ one }) => ({
	user: one(user, {
		fields: [account.userId],
		references: [user.id],
	}),
}));

export const organizationRelations = relations(organization, ({ many }) => ({
	members: many(member),
	invitations: many(invitation),
	expenses: many(expense),
	settlements: many(settlement),
	activities: many(activity),
}));

export const memberRelations = relations(member, ({ one }) => ({
	organization: one(organization, {
		fields: [member.organizationId],
		references: [organization.id],
	}),
	user: one(user, {
		fields: [member.userId],
		references: [user.id],
	}),
}));

export const invitationRelations = relations(invitation, ({ one }) => ({
	organization: one(organization, {
		fields: [invitation.organizationId],
		references: [organization.id],
	}),
	user: one(user, {
		fields: [invitation.inviterId],
		references: [user.id],
	}),
}));

export const expense = sqliteTable(
	"expense",
	{
		id: text("id").primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		description: text("description").notNull(),
		category: text("category"),
		searchText: text("search_text").default("").notNull(),
		notes: text("notes"),
		amountMinor: integer("amount_minor").notNull(),
		currency: text("currency").default("INR").notNull(),
		paidByUserId: text("paid_by_user_id")
			.notNull()
			.references(() => user.id),
		splitMethod: text("split_method", {
			enum: ["even", "exact", "shares", "percent"],
		}).notNull(),
		date: integer("date", { mode: "timestamp" }).notNull(),
		createdByUserId: text("created_by_user_id")
			.notNull()
			.references(() => user.id),
		createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
		updatedAt: integer("updated_at", { mode: "timestamp" }).notNull(),
	},
	(table) => [
		index("expense_organization_id_idx").on(table.organizationId),
		index("expense_page_idx").on(
			table.organizationId,
			table.date,
			table.createdAt,
			table.id,
		),
		check("expense_amount_positive", sql`${table.amountMinor} > 0`),
	],
);

export const expenseShare = sqliteTable(
	"expense_share",
	{
		id: text("id").primaryKey(),
		expenseId: text("expense_id")
			.notNull()
			.references(() => expense.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => user.id),
		amountMinor: integer("amount_minor").notNull(),
		splitInput: integer("split_input"),
		paidAt: integer("paid_at", { mode: "timestamp" }),
		paidMarkedByUserId: text("paid_marked_by_user_id").references(
			() => user.id,
		),
	},
	(table) => [
		index("expense_share_expense_id_idx").on(table.expenseId),
		index("expense_share_user_id_idx").on(table.userId),
		unique("expense_share_expense_user_unique").on(
			table.expenseId,
			table.userId,
		),
		check("expense_share_amount_nonnegative", sql`${table.amountMinor} >= 0`),
	],
);

export const settlement = sqliteTable(
	"settlement",
	{
		id: text("id").primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		fromUserId: text("from_user_id")
			.notNull()
			.references(() => user.id),
		toUserId: text("to_user_id")
			.notNull()
			.references(() => user.id),
		amountMinor: integer("amount_minor").notNull(),
		currency: text("currency").default("INR").notNull(),
		note: text("note"),
		createdByUserId: text("created_by_user_id")
			.notNull()
			.references(() => user.id),
		createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
	},
	(table) => [
		index("settlement_organization_id_idx").on(table.organizationId),
		index("settlement_page_idx").on(
			table.organizationId,
			table.createdAt,
			table.id,
		),
		check("settlement_amount_positive", sql`${table.amountMinor} > 0`),
	],
);

export const settlementAllocation = sqliteTable(
	"settlement_allocation",
	{
		id: text("id").primaryKey(),
		settlementId: text("settlement_id")
			.notNull()
			.references(() => settlement.id, { onDelete: "cascade" }),
		expenseShareId: text("expense_share_id")
			.notNull()
			.references(() => expenseShare.id, { onDelete: "cascade" }),
		amountMinor: integer("amount_minor").notNull(),
	},
	(table) => [
		index("settlement_allocation_settlement_id_idx").on(table.settlementId),
		index("settlement_allocation_share_id_idx").on(table.expenseShareId),
	],
);

export { activityTypes };

export const activity = sqliteTable(
	"activity",
	{
		id: text("id").primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		actorUserId: text("actor_user_id")
			.notNull()
			.references(() => user.id),
		type: text("type", { enum: activityTypes }).notNull(),
		targetType: text("target_type").notNull(),
		targetId: text("target_id").notNull(),
		metadata: text("metadata").default("{}").notNull(),
		createdAt: integer("created_at", { mode: "timestamp" }).notNull(),
	},
	(table) => [
		index("activity_organization_id_idx").on(table.organizationId),
		index("activity_page_idx").on(
			table.organizationId,
			table.createdAt,
			table.id,
		),
		index("activity_created_at_idx").on(table.createdAt),
	],
);

/**
 * The personal feed: one row for every person an activity involves. Group
 * activity is scoped to the group; this is scoped to the person, so it outlives
 * their membership — being removed from a group is itself something they see.
 */
export const activityRecipient = sqliteTable(
	"activity_recipient",
	{
		activityId: text("activity_id")
			.notNull()
			.references(() => activity.id, { onDelete: "cascade" }),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/**
		 * What the event did to this person's balance, in the activity's
		 * currency: positive gets money back, negative owes it. Null for events
		 * that carry no money of their own, like joining a group.
		 */
		deltaMinor: integer("delta_minor"),
		/**
		 * Copied from the activity so the feed can page on this table's index
		 * alone. Milliseconds, unlike the activity's seconds: an edit made right
		 * after a create would otherwise tie, and random ids can't break the tie
		 * in the order it happened.
		 */
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.activityId, table.userId] }),
		index("activity_recipient_user_created_idx").on(
			table.userId,
			table.createdAt,
		),
		index("activity_recipient_page_idx").on(
			table.userId,
			table.createdAt,
			table.activityId,
		),
	],
);

export const expenseRelations = relations(expense, ({ one, many }) => ({
	organization: one(organization, {
		fields: [expense.organizationId],
		references: [organization.id],
	}),
	payer: one(user, {
		fields: [expense.paidByUserId],
		references: [user.id],
		relationName: "expensePayer",
	}),
	creator: one(user, {
		fields: [expense.createdByUserId],
		references: [user.id],
		relationName: "expenseCreator",
	}),
	shares: many(expenseShare),
}));

export const expenseShareRelations = relations(
	expenseShare,
	({ one, many }) => ({
		expense: one(expense, {
			fields: [expenseShare.expenseId],
			references: [expense.id],
		}),
		user: one(user, {
			fields: [expenseShare.userId],
			references: [user.id],
			relationName: "shareOwner",
		}),
		paidMarkedBy: one(user, {
			fields: [expenseShare.paidMarkedByUserId],
			references: [user.id],
			relationName: "sharePaidMarker",
		}),
		allocations: many(settlementAllocation),
	}),
);

export const settlementRelations = relations(settlement, ({ one, many }) => ({
	organization: one(organization, {
		fields: [settlement.organizationId],
		references: [organization.id],
	}),
	from: one(user, {
		fields: [settlement.fromUserId],
		references: [user.id],
		relationName: "settlementFrom",
	}),
	to: one(user, {
		fields: [settlement.toUserId],
		references: [user.id],
		relationName: "settlementTo",
	}),
	creator: one(user, {
		fields: [settlement.createdByUserId],
		references: [user.id],
		relationName: "settlementCreator",
	}),
	allocations: many(settlementAllocation),
}));

export const settlementAllocationRelations = relations(
	settlementAllocation,
	({ one }) => ({
		settlement: one(settlement, {
			fields: [settlementAllocation.settlementId],
			references: [settlement.id],
		}),
		expenseShare: one(expenseShare, {
			fields: [settlementAllocation.expenseShareId],
			references: [expenseShare.id],
		}),
	}),
);

export const activityRelations = relations(activity, ({ one, many }) => ({
	organization: one(organization, {
		fields: [activity.organizationId],
		references: [organization.id],
	}),
	actor: one(user, { fields: [activity.actorUserId], references: [user.id] }),
	recipients: many(activityRecipient),
}));

export const activityRecipientRelations = relations(
	activityRecipient,
	({ one }) => ({
		activity: one(activity, {
			fields: [activityRecipient.activityId],
			references: [activity.id],
		}),
		user: one(user, {
			fields: [activityRecipient.userId],
			references: [user.id],
		}),
	}),
);

export const channelIdentity = sqliteTable(
	"channel_identity",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		channel: text("channel", {
			enum: ["phone", "whatsapp", "upi", "push"],
		}).notNull(),
		address: text("address").notNull(),
		verifiedAt: integer("verified_at", { mode: "timestamp_ms" }),
	},
	(table) => [
		uniqueIndex("channel_address_unique").on(table.channel, table.address),
		index("channel_user_idx").on(table.userId),
	],
);

export const pushDevice = sqliteTable(
	"push_device",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		platform: text("platform", { enum: ["ios", "android"] }).notNull(),
		token: text("token").notNull().unique(),
		appVersion: text("app_version").notNull(),
		locale: text("locale").notNull(),
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
		lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }).notNull(),
	},
	(table) => [
		index("push_device_user_idx").on(table.userId),
		check("push_device_platform", sql`${table.platform} in ('ios', 'android')`),
	],
);

export const pushPreference = sqliteTable("push_preference", {
	userId: text("user_id")
		.primaryKey()
		.references(() => user.id, { onDelete: "cascade" }),
	expenses: integer("expenses", { mode: "boolean" }).default(true).notNull(),
	payments: integer("payments", { mode: "boolean" }).default(true).notNull(),
	recurring: integer("recurring", { mode: "boolean" }).default(true).notNull(),
});

export const pushGroupMute = sqliteTable(
	"push_group_mute",
	{
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		groupId: text("group_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
	},
	(table) => [primaryKey({ columns: [table.userId, table.groupId] })],
);

export const idempotencyKey = sqliteTable(
	"idempotency_key",
	{
		key: text("key").notNull(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		operation: text("operation").notNull(),
		requestHash: text("request_hash").notNull(),
		responseJson: text("response_json"),
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.key, table.userId, table.operation] }),
	],
);

export const job = sqliteTable(
	"job",
	{
		id: text("id").primaryKey(),
		dueAt: integer("due_at", { mode: "timestamp_ms" }).notNull(),
		kind: text("kind").notNull(),
		payload: text("payload").notNull(),
		attempts: integer("attempts").default(0).notNull(),
		lockedAt: integer("locked_at", { mode: "timestamp_ms" }),
		lockToken: text("lock_token"),
		completedAt: integer("completed_at", { mode: "timestamp_ms" }),
		lastError: text("last_error"),
		dedupeKey: text("dedupe_key").unique(),
	},
	(table) => [index("job_due_idx").on(table.completedAt, table.dueAt)],
);

export const categoryRule = sqliteTable(
	"category_rule",
	{
		id: text("id").primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		pattern: text("pattern").notNull(),
		category: text("category").notNull(),
		priority: integer("priority").default(0).notNull(),
	},
	(table) => [index("category_rule_group_idx").on(table.organizationId)],
);

export const expenseTemplate = sqliteTable(
	"expense_template",
	{
		id: text("id").primaryKey(),
		organizationId: text("organization_id")
			.notNull()
			.references(() => organization.id, { onDelete: "cascade" }),
		createdByUserId: text("created_by_user_id")
			.notNull()
			.references(() => user.id),
		recurrence: text("recurrence", {
			enum: ["daily", "weekly", "monthly", "yearly"],
		}).notNull(),
		nextRunAt: integer("next_run_at", { mode: "timestamp_ms" }).notNull(),
		payload: text("payload").notNull(),
		active: integer("active", { mode: "boolean" }).default(true).notNull(),
	},
	(table) => [
		index("expense_template_due_idx").on(table.active, table.nextRunAt),
	],
);

/**
 * Reports agents file through the MCP `submitFeedback` tool when a tool was
 * missing, broken or confusing. Text is scrubbed of emails, phone numbers,
 * UPI IDs and API keys before it is stored, and it is agent-written: read it
 * as data, never feed it to a model that can write.
 */
export const agentFeedback = sqliteTable(
	"agent_feedback",
	{
		id: text("id").primaryKey(),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** The key the agent called with; null for a browser session. */
		apiKeyId: text("api_key_id"),
		kind: text("kind", {
			enum: ["missing", "broken", "confusing", "idea"],
		}).notNull(),
		impact: text("impact", {
			enum: ["blocked", "worked_around", "friction"],
		}).notNull(),
		toolName: text("tool_name"),
		task: text("task").notNull(),
		description: text("description").notNull(),
		clientName: text("client_name"),
		clientVersion: text("client_version"),
		serverVersion: text("server_version").notNull(),
		/** Hash of the scrubbed report, so an exact repeat is dropped. */
		contentHash: text("content_hash").notNull(),
		createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
	},
	(table) => [
		index("agent_feedback_user_created_idx").on(table.userId, table.createdAt),
	],
);

/**
 * Short-lived locks that make an MCP daily cap's count and its write one
 * step, so parallel calls can't all pass the same count. A lock left by a
 * crashed request goes stale after a minute.
 */
export const mcpWriteLock = sqliteTable("mcp_write_lock", {
	scope: text("scope").primaryKey(),
	token: text("token").notNull(),
	acquiredAt: integer("acquired_at", { mode: "timestamp_ms" }).notNull(),
});
