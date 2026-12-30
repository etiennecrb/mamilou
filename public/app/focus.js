// The focus ring after a touch. The page moves the focus as it opens a sidebar, a panel, a dialog or a menu, which a
// keyboard and a screen reader need. A browser shows the ring (`:focus-visible`), and a button's tooltip with it, on
// what a script gives the focus to, unless a press had just given it to something else: Safari gives none to a button
// pressed, so an iPhone would show both each time something opens. After a touch, what takes the focus keeps it without
// them. The next key brings them back, whatever the screen: an iPhone or a tablet may have a keyboard too.

/** A field that takes words: the browser always shows its focus, and losing it would put a phone's keyboard away. */
const FIELD = 'textarea, select, input:not([type="checkbox"], [type="radio"])';

/** Whether the reader's last act was a touch, or a pen's, rather than a mouse's or a key's. */
let touched = false;
/** What took the focus without its ring, until a key brings the ring back. */
let quieted;
/** Whether what has the focus is being given it again (`focusAgain`). */
let refocusing = false;

addEventListener(
	"pointerdown",
	(event) => {
		touched = event.pointerType !== "mouse";
	},
	true,
);

// Words typed in a field say nothing of how the reader goes about the page, since a phone's own keyboard types them too:
// its Return, which sends a dialog's form, is still a touch.
addEventListener(
	"keydown",
	({ key, target }) => {
		if (key === "Tab" || key === "Escape" || !target.matches?.(FIELD)) {
			touched = false;
			if (quieted === document.activeElement) {
				focusAgain(quieted, true);
			}
			quieted = undefined;
		}
	},
	true,
);

// The focus left the page, for an app's frame or the browser's own bar: the page is not told of the key that brings it
// back.
addEventListener("blur", () => {
	touched = false;
});

/**
 * Gives `element` the focus it has again, with its ring or without: a browser changes nothing of a focus it already
 * gave.
 */
function focusAgain(element, focusVisible) {
	refocusing = true;
	element.blur();
	element.focus({ preventScroll: true, focusVisible });
	refocusing = false;
}

// Before any other listener, and with nothing said to them of the focus lost and given back meanwhile: the composer
// folds when the focus leaves the page, say. Safari before 18.4 knows no `focusVisible`, and shows the ring as before.
for (const type of ["focusout", "focusin"]) {
	addEventListener(
		type,
		(event) => {
			if (refocusing) {
				event.stopImmediatePropagation();
			} else if (type === "focusin" && touched && event.target.matches?.(`:focus-visible:not(${FIELD})`)) {
				quieted = event.target;
				focusAgain(quieted, false);
			}
		},
		true,
	);
}
