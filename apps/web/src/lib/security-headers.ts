/**
 * Headers every page and API response carries. The CSP is deliberately
 * narrow for now: it stops other sites framing the app (clickjacking) and
 * blocks <base> and plugin injection, without restricting scripts, styles or
 * connections, which need a browser pass before they can be tightened.
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
	"Content-Security-Policy":
		"frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
	"X-Frame-Options": "DENY",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "strict-origin-when-cross-origin",
	"Permissions-Policy":
		"camera=(), microphone=(), geolocation=(), payment=(), usb=()",
	"Strict-Transport-Security": "max-age=63072000; includeSubDomains",
};

/** Adds the headers a response doesn't already set, in place. */
export function addSecurityHeaders(headers: Headers): Headers {
	for (const [name, value] of Object.entries(SECURITY_HEADERS))
		if (!headers.has(name)) headers.set(name, value);
	return headers;
}
