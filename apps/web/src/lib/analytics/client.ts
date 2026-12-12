import posthog from "posthog-js";

import { scrubPostHogEvent } from "#/lib/scrub-url";

const projectToken = import.meta.env.VITE_POSTHOG_PROJECT_TOKEN;

if (typeof window !== "undefined" && projectToken) {
	posthog.init(projectToken, {
		api_host: import.meta.env.VITE_POSTHOG_HOST,
		// This is a financial app: only explicit, countable events are collected.
		autocapture: false,
		capture_pageview: false,
		capture_pageleave: true,
		capture_exceptions: false,
		disable_session_recording: true,
		person_profiles: "identified_only",
		// Automatic URL properties keep the query string, so reset and invite
		// tokens would reach PostHog on $pageleave and on person properties.
		before_send: scrubPostHogEvent,
	});
}

export const analyticsEnabled = Boolean(projectToken);
export { posthog };
