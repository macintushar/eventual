import { createFileRoute } from "@tanstack/react-router";
import type {} from "@tanstack/react-start";
import { eq } from "drizzle-orm";
import { db } from "#/db";
import { user } from "#/db/schema";
import { auth, presentedApiKey } from "#/lib/auth";
import { getAppLogger } from "#/lib/logging";
import { canImpersonate, type Permissions } from "#/lib/permissions";
import { pendingVerificationCookie } from "#/server/pending-verification";

/**
 * Better Auth's organization plugin publishes its own group endpoints
 * (create, invite, remove, change roles, delete, leave...). The app never
 * calls them: groups go through our own operations, which check balances,
 * guests and roles and write the activity log. Left open, they let anyone
 * signed in skip those checks, so they are closed for every caller.
 */
const CLOSED_PREFIX = "/api/auth/organization/";

function refuseClosed(request: Request) {
	if (!new URL(request.url).pathname.startsWith(CLOSED_PREFIX)) return null;
	return Response.json(
		{ code: "NOT_FOUND", message: "Not found" },
		{ status: 404 },
	);
}

/**
 * Better Auth treats a valid API key as its owner's session
 * (`enableSessionForAPIKeys`), and knows nothing about our scopes. So keys are
 * stopped here unless they opted into full account access, and even then only
 * reach the session and profile endpoints: credentials (password, email,
 * sessions, account deletion, API keys) stay cookie-only for every key.
 */
const KEY_PATHS = ["/api/auth/get-session", "/api/auth/update-user"];

async function refuseApiKey(request: Request) {
	const key = presentedApiKey(request.headers);
	if (!key) return null;
	const path = new URL(request.url).pathname;
	if (KEY_PATHS.includes(path)) {
		const result = await auth.api.verifyApiKey({ body: { key } });
		if (
			result.valid &&
			canImpersonate((result.key?.permissions ?? null) as Permissions | null)
		)
			return null;
	}
	return Response.json(
		{
			code: "FORBIDDEN",
			message: "API keys can't use this endpoint",
		},
		{ status: 403 },
	);
}

async function handleGet(request: Request) {
	return (
		refuseClosed(request) ??
		(await refuseApiKey(request)) ??
		handleAuth(request)
	);
}

async function handleAuth(request: Request) {
	const response = await auth.handler(request);
	getAppLogger("auth")[response.ok ? "info" : "warning"](
		"Authentication response",
		{ status: response.status },
	);
	return response;
}

async function handlePost(request: Request) {
	const refused = refuseClosed(request) ?? (await refuseApiKey(request));
	if (refused) return refused;
	if (new URL(request.url).pathname !== "/api/auth/sign-in/email")
		return handleAuth(request);

	const body = await request
		.clone()
		.json()
		.catch(() => null);
	const response = await handleAuth(request);
	if (response.status !== 403 || typeof body?.email !== "string")
		return response;
	const error = await response
		.clone()
		.json()
		.catch(() => null);
	if (error?.code !== "EMAIL_NOT_VERIFIED") return response;

	// Better Auth reaches EMAIL_NOT_VERIFIED only after verifying the password.
	const [pendingUser] = await db
		.select({ id: user.id, email: user.email, verified: user.emailVerified })
		.from(user)
		.where(eq(user.email, body.email.toLowerCase()))
		.limit(1);
	if (!pendingUser || pendingUser.verified) return response;
	const headers = new Headers(response.headers);
	headers.append(
		"set-cookie",
		pendingVerificationCookie(pendingUser.id, pendingUser.email),
	);
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

export const Route = createFileRoute("/api/auth/$")({
	server: {
		handlers: {
			GET: ({ request }) => handleGet(request),
			POST: ({ request }) => handlePost(request),
		},
	},
});
