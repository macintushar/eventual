import * as Sentry from "@sentry/tanstackstart-react";

import { configureLogging } from "#/lib/logging-config";
import { scrubBreadcrumb, scrubSentryEvent } from "#/lib/scrub-url";

const dsn = import.meta.env.VITE_SENTRY_DSN;

Sentry.init({
	dsn,
	enableLogs: true,
	enabled: Boolean(dsn),
	environment: import.meta.env.MODE,
	sendDefaultPii: false,
	tracesSampleRate: import.meta.env.PROD ? 0.1 : 1,
	integrations: [
		Sentry.replayIntegration({ maskAllText: true, blockAllMedia: true }),
	],
	// Keep ambient recording off; retain context only for sessions that error.
	replaysSessionSampleRate: 0,
	replaysOnErrorSampleRate: 1,
	// Strip bodies, cookies, auth headers and every URL's query string: reset,
	// verification and invite links carry their secret there.
	beforeSend: scrubSentryEvent,
	beforeSendTransaction: scrubSentryEvent,
	beforeBreadcrumb: scrubBreadcrumb,
});

configureLogging({
	runtime: "client",
	production: import.meta.env.PROD,
	sentryEnabled: Boolean(dsn),
	level: import.meta.env.VITE_LOG_LEVEL,
});
