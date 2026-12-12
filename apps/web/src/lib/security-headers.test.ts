import assert from "node:assert/strict";
import { test } from "node:test";
import { addSecurityHeaders, SECURITY_HEADERS } from "./security-headers";

test("adds every security header to a plain response", () => {
	const headers = addSecurityHeaders(
		new Headers({ "content-type": "text/html" }),
	);
	for (const [name, value] of Object.entries(SECURITY_HEADERS))
		assert.equal(headers.get(name), value);
	assert.equal(headers.get("content-type"), "text/html");
	assert.match(
		headers.get("content-security-policy") ?? "",
		/frame-ancestors 'none'/,
	);
});

test("keeps a header a route already set", () => {
	const headers = addSecurityHeaders(
		new Headers({ "Referrer-Policy": "no-referrer" }),
	);
	assert.equal(headers.get("referrer-policy"), "no-referrer");
	assert.equal(headers.get("x-frame-options"), "DENY");
});
