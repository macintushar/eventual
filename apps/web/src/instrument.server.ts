import { AsyncLocalStorage } from "node:async_hooks";
import * as Sentry from "@sentry/tanstackstart-react";

import { configureLogging } from "#/lib/logging-config";
import { scrubBreadcrumb, scrubSentryEvent } from "#/lib/scrub-url";

const dsn = process.env.SENTRY_DSN;

Sentry.init({
	dsn,
	enableLogs: true,
	enabled: Boolean(dsn),
	environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
	release: process.env.VERCEL_GIT_COMMIT_SHA,
	sendDefaultPii: false,
	tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 1,
	// Strip bodies, cookies, auth headers and every URL's query string: reset,
	// verification and invite links carry their secret there.
	beforeSend: scrubSentryEvent,
	beforeSendTransaction: scrubSentryEvent,
	beforeBreadcrumb: scrubBreadcrumb,
});

configureLogging({
	contextLocalStorage: new AsyncLocalStorage<Record<string, unknown>>(),
	runtime: "server",
	production: process.env.NODE_ENV === "production",
	sentryEnabled: Boolean(dsn),
	level: process.env.LOG_LEVEL,
});
