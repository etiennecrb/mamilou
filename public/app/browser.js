// What the page's modules ask of the browser, each in one place: how a link was clicked, whose keyboard it is, whether
// things may move, and what the tab remembers from one page to the next.

/**
 * Whether the page may answer a click on a link itself: with a modifier or another button, the browser opens it its own
 * way, in a new tab say.
 */
export const plainClick = (event) =>
	event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/** Whether the keyboard is Apple's, whose shortcuts take ⌘ where the others take Ctrl. */
export const APPLE_KEYS = /mac|iphone|ipad|ipod/i.test(navigator.userAgentData?.platform ?? navigator.platform ?? "");

/** Matches while things may move on the page: not for a reader who asked their system for less motion. */
export const motion = matchMedia("(prefers-reduced-motion: no-preference)");

/** Matches for a reader with a mouse, whose keyboard is always there: a caret brings none up over the page. */
export const mouse = matchMedia("(pointer: fine)");

/** What the tab remembers under `key` (`remember`), or `undefined`. */
export function recall(key) {
	try {
		return JSON.parse(sessionStorage.getItem(key) ?? "null") ?? undefined;
	} catch {
		// No storage, or garbage in it.
		return undefined;
	}
}

/**
 * Has the tab remember `value` under `key`, from one page to the next, or forget it when `undefined`. In a browser that
 * denies storage, it lasts as long as the page.
 */
export function remember(key, value) {
	try {
		if (value === undefined) {
			sessionStorage.removeItem(key);
		} else {
			sessionStorage.setItem(key, JSON.stringify(value));
		}
	} catch {
		// No storage.
	}
}

/**
 * Whether the page is the app pinned to a phone's home screen, or installed: there it has no back button and no tabs.
 */
export const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
