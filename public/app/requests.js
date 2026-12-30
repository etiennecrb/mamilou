// The requests the page makes itself, htmx's, uploads and PDF.js's included: each says that a script makes it. Once the
// sign-in ended, Cloudflare Access answers such a request 401, and any other with its sign-in page's address, on another
// site: a script can't follow it there, and could not tell it from a network that is down.

/** What every request of the page carries. */
export const FROM_SCRIPT = { "X-Requested-With": "XMLHttpRequest" };

/** The answer to a request once the sign-in ended: never one of the app's own, which answers 403 to a stranger. */
export const SIGN_IN_ENDED = 401;

/**
 * `fetch`, as every module here calls it: `init.headers` is a plain object. One that nothing answers rejects with the
 * status 0, which an error of the page's own has not, nor a request it gave up itself (`init.signal`).
 */
export async function request(address, { headers, ...init } = {}) {
	try {
		return await fetch(address, { ...init, headers: { ...FROM_SCRIPT, ...headers } });
	} catch (error) {
		throw init.signal?.aborted ? error : Object.assign(error, { status: 0 });
	}
}

/**
 * The words of a failed answer that are for the person, which `App-Reason` marks (`sayWhy`, src/server/http.ts), or
 * none: any other's, a route's own short ones or a proxy's page, are never shown. Of an XMLHttpRequest, as htmx's are.
 */
export const reasonOf = (xhr) => (xhr?.getResponseHeader("App-Reason") ? xhr.responseText : "");
/** The same, of a `fetch`'s answer. */
export const reasonIn = async (response) =>
	response.headers.has("App-Reason") ? await response.text().catch(() => "") : "";
