// The requests the page makes itself, htmx's, uploads and PDF.js's included: each says that a script makes it. Once the
// sign-in ended, Cloudflare Access answers such a request 401, and any other with its sign-in page's address, on another
// site: a script can't follow it there, and could not tell it from a network that is down.

/** What every request of the page carries. */
export const FROM_SCRIPT = { "X-Requested-With": "XMLHttpRequest" };

/** The answer to a request once the sign-in ended: never one of the app's own, which answers 403 to a stranger. */
export const SIGN_IN_ENDED = 401;

/** `fetch`, as every module here calls it: `init.headers` is a plain object. */
export const request = (address, { headers, ...init } = {}) =>
	fetch(address, { ...init, headers: { ...FROM_SCRIPT, ...headers } });
