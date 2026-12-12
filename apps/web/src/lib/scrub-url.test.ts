import assert from "node:assert/strict";
import { test } from "node:test";
import {
	scrubBreadcrumb,
	scrubPostHogEvent,
	scrubSentryEvent,
	withoutQuery,
} from "./scrub-url";

const RESET = "https://eventual.test/reset-password?token=secret-token#x";

test("drops the query and hash from URLs and paths, and keeps other text", () => {
	assert.equal(withoutQuery(RESET), "https://eventual.test/reset-password");
	assert.equal(withoutQuery("/reset-password?token=t"), "/reset-password");
	assert.equal(withoutQuery("eventual://auth?token=t"), "eventual://auth");
	assert.equal(withoutQuery("what? nothing"), "what? nothing");
	assert.equal(
		withoutQuery("https://eventual.test/a"),
		"https://eventual.test/a",
	);
});

test("PostHog events keep no token in any URL property", () => {
	const event = scrubPostHogEvent({
		event: "$pageleave",
		properties: {
			$current_url: RESET,
			$session_entry_url: RESET,
			$pathname: "/reset-password",
			$referrer: "$direct",
			duration: 3,
		},
		$set_once: { $initial_current_url: RESET },
		$set: { $current_url: RESET },
	});
	assert.doesNotMatch(JSON.stringify(event), /secret-token/);
	assert.equal(
		event?.properties.$current_url,
		"https://eventual.test/reset-password",
	);
	assert.equal(event?.properties.duration, 3);
	assert.equal(scrubPostHogEvent(null), null);
});

test("Sentry events and transactions lose tokens, bodies and secret headers", () => {
	const event = scrubSentryEvent({
		request: {
			url: RESET,
			data: { password: "p" },
			cookies: { session: "s" },
			query_string: "token=secret-token",
			headers: {
				"X-Api-Key": "ev_secret-token",
				Authorization: "Bearer secret-token",
				cookie: "session=secret-token",
				"user-agent": "test",
			},
		},
		breadcrumbs: [
			{ data: { from: "/login", to: "/reset-password?token=secret-token" } },
			{ data: { url: `${RESET}`, method: "GET", status_code: 200 } },
		],
		spans: [
			{
				data: {
					"url.full": RESET,
					"url.query": "?token=secret-token",
					"http.query": "token=secret-token",
				},
			},
		],
		contexts: { trace: { data: { url: RESET } } },
	});
	assert.doesNotMatch(JSON.stringify(event), /secret-token|"password"/);
	assert.deepEqual(event.request?.headers, { "user-agent": "test" });
	assert.equal(event.breadcrumbs?.[1]?.data?.status_code, 200);
});

test("breadcrumbs keep only the path", () => {
	const crumb = scrubBreadcrumb({
		category: "navigation",
		data: { from: RESET, to: "/groups" },
	});
	assert.deepEqual(crumb.data, {
		from: "https://eventual.test/reset-password",
		to: "/groups",
	});
});
