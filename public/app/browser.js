// What the page's modules ask of the browser, each in one place.

/**
 * Whether the page may answer a click on a link itself: with a modifier or another button, the browser opens it its own
 * way, in a new tab say.
 */
export const plainClick = (event) =>
	event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
