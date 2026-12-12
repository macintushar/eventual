/**
 * Reset, verification and invite links carry secrets in their query string.
 * Analytics and error reports only ever need the page, so everything after
 * the path is dropped before anything leaves the browser or the server.
 */

const URL_LIKE = /^(?:[a-z][a-z0-9+.-]*:\/\/|\/)/i;

/** `https://x.test/a?token=1#b` becomes `https://x.test/a`. Other text is kept. */
export function withoutQuery(value: string): string {
	if (!URL_LIKE.test(value)) return value;
	const cut = value.search(/[?#]/);
	return cut === -1 ? value : value.slice(0, cut);
}

/** Strips the query and hash from every URL-looking string value, in place. */
export function scrubUrlValues<T extends Record<string, unknown>>(
	values: T | null | undefined,
): T | null | undefined {
	if (!values) return values;
	for (const [key, value] of Object.entries(values)) {
		if (typeof value === "string")
			(values as Record<string, unknown>)[key] = withoutQuery(value);
	}
	return values;
}

const SECRET_HEADERS = ["authorization", "cookie", "x-api-key"];
const QUERY_KEYS = ["url.query", "http.query", "query"];

type ScrubbableEvent = {
	request?: {
		url?: string;
		data?: unknown;
		cookies?: unknown;
		query_string?: unknown;
		headers?: Record<string, string>;
	};
	breadcrumbs?: { data?: Record<string, unknown> }[];
	spans?: { data?: Record<string, unknown> }[];
	contexts?: { trace?: { data?: Record<string, unknown> } };
};

function scrubSpanData(data: Record<string, unknown> | undefined) {
	if (!data) return;
	for (const key of QUERY_KEYS) delete data[key];
	scrubUrlValues(data);
}

/** Shared by Sentry's beforeSend and beforeSendTransaction on both runtimes. */
export function scrubSentryEvent<T extends ScrubbableEvent>(event: T): T {
	const request = event.request;
	if (request) {
		delete request.data;
		delete request.cookies;
		delete request.query_string;
		if (request.url) request.url = withoutQuery(request.url);
		if (request.headers)
			for (const name of Object.keys(request.headers))
				if (SECRET_HEADERS.includes(name.toLowerCase()))
					delete request.headers[name];
	}
	for (const crumb of event.breadcrumbs ?? []) scrubUrlValues(crumb.data);
	for (const span of event.spans ?? []) scrubSpanData(span.data);
	scrubSpanData(event.contexts?.trace?.data);
	return event;
}

/** Sentry's beforeBreadcrumb: navigation and fetch crumbs keep only paths. */
export function scrubBreadcrumb<T extends { data?: Record<string, unknown> }>(
	crumb: T,
): T {
	scrubUrlValues(crumb.data);
	return crumb;
}

type PostHogEvent = {
	properties?: Record<string, unknown>;
	$set?: Record<string, unknown>;
	$set_once?: Record<string, unknown>;
};

/**
 * PostHog's before_send. Its automatic URL properties ($current_url,
 * $session_entry_url, $initial_current_url, $referrer...) are captured with
 * the query string, including on $pageleave and on person properties.
 */
export function scrubPostHogEvent<T extends PostHogEvent>(event: T | null) {
	if (!event) return event;
	scrubUrlValues(event.properties);
	scrubUrlValues(event.$set);
	scrubUrlValues(event.$set_once);
	return event;
}
