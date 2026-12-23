// Pushing a notice away with a finger. The notices hang under the header (styles/app.css), while Basecoat's script, made
// for toasts at the bottom of the screen, follows a swipe down or towards the end: here a push up takes one away, by
// Basecoat's own thresholds, and a pull down does nothing. Sideways stays Basecoat's, and so do the pause while a
// finger holds a notice and what follows a release: it sees every press and release, but no vertical move.
let push;

document.addEventListener(
	"pointerdown",
	(event) => {
		// The presses Basecoat follows: a second finger, and one on a button or a link, are not.
		const toast = event.target.closest?.('.toaster .toast:not([aria-hidden="true"])');
		if (toast && event.isPrimary && event.button === 0 && !event.target.closest("a, button")) {
			push = { toast, id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp, distance: 0 };
		}
	},
	true,
);

document.addEventListener(
	"pointermove",
	(event) => {
		if (event.pointerId !== push?.id) {
			return;
		}
		const { toast } = push;
		const dx = event.clientX - push.x;
		const dy = event.clientY - push.y;
		if (push.vertical === undefined) {
			if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) {
				return;
			}
			push.vertical = Math.abs(dy) >= Math.abs(dx);
		}
		if (!push.vertical) {
			// Until it follows the finger, Basecoat would take a drift down for a swipe down.
			if (toast.dataset.toastSwiping === undefined && dy >= dx) {
				event.stopPropagation();
			}
			return;
		}
		event.stopPropagation();
		push.distance = Math.max(0, -dy);
		if (push.distance > 0) {
			toast.dataset.toastSwiping = "";
		}
		toast.style.setProperty("--toast-swipe-y", `${-push.distance}px`);
	},
	true,
);

// Before Basecoat's own end of the press, which puts back a notice that stays.
function release(event) {
	if (event.pointerId !== push?.id) {
		return;
	}
	const { toast, distance, time } = push;
	push = undefined;
	const fast = distance > 10 && distance / Math.max(1, event.timeStamp - time) > 0.5;
	if (event.type === "pointerup" && (distance > 40 || fast)) {
		// It leaves as any notice does, from where the finger left it.
		delete toast.dataset.toastSwiping;
		toast.close();
	}
}
document.addEventListener("pointerup", release, true);
document.addEventListener("pointercancel", release, true);
