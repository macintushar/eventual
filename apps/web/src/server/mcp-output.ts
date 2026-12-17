/**
 * What MCP tools hand back to agents. An agent needs ids, names and amounts to
 * do its job; it never needs anyone's email, phone, UPI ID, Wisetag, bio or
 * photo, and an agent's context is easy to leak (logs, transcripts, other
 * tools). So every tool result passes through `forAgents`, and the tools
 * whose operation returns more than an agent needs get an explicit shape.
 */

/** Keys that never reach an agent, wherever they appear in a result. */
const privateKeys = new Set([
	"email",
	"emailVerified",
	"emailReminders",
	"phone",
	"invitedEmail",
	"upiVpa",
	"wiseTag",
	"bio",
	"image",
	"isEmailPublic",
	"isPhonePublic",
	"claimedAt",
	// A lowercased copy of an expense's description and notes.
	"searchText",
]);

export type AgentPerson = { userId: string; name: string; isGuest: boolean };

type UserRow = { id: string; name: string; isGuest: boolean };

/** A full user row, as expense and settlement payloads embed one. */
function isUserRow(value: Record<string, unknown>): value is UserRow {
	return (
		typeof value.id === "string" &&
		typeof value.name === "string" &&
		typeof value.isGuest === "boolean" &&
		"emailVerified" in value
	);
}

export const person = (row: UserRow): AgentPerson => ({
	userId: row.id,
	name: row.name,
	isGuest: row.isGuest,
});

/**
 * Replaces embedded user rows with `{ userId, name, isGuest }` and drops
 * private keys anywhere in the value. Dates become ISO strings, as they would
 * in JSON anyway.
 */
export function forAgents(value: unknown): unknown {
	if (value instanceof Date) return value.toISOString();
	if (Array.isArray(value)) return value.map(forAgents);
	if (!value || typeof value !== "object") return value;
	const record = value as Record<string, unknown>;
	if (isUserRow(record)) return person(record);
	return Object.fromEntries(
		Object.entries(record)
			.filter(([key]) => !privateKeys.has(key))
			.map(([key, item]) => [key, forAgents(item)]),
	);
}

type MemberRow = {
	userId: string;
	name: string;
	isGuest: boolean;
	role: string;
	weight: number;
};

export const agentMember = (row: MemberRow) => ({
	userId: row.userId,
	name: row.name,
	isGuest: row.isGuest,
	role: row.role,
	weight: row.weight,
});

/** Results shaped for the tools whose operation returns more than agents need. */
export const toolPresenters: Record<
	string,
	(result: unknown, input: Record<string, unknown>) => unknown
> = {
	listGroupMembers: (result) => (result as MemberRow[]).map(agentMember),
	addGuest: (result, input) => ({
		groupId: input.groupId,
		userId: (result as { userId: string }).userId,
		name: input.name,
		isGuest: true,
	}),
	createGroup: (result) => {
		const group = result as { id: string; name: string; members: MemberRow[] };
		return {
			groupId: group.id,
			name: group.name,
			members: group.members.map(agentMember),
		};
	},
};

export function presentForAgent(
	tool: string,
	result: unknown,
	input: Record<string, unknown>,
) {
	const present = toolPresenters[tool];
	return forAgents(present ? present(result, input) : result);
}
