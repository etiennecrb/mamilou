// The image viewer: an image of the transcript or of the panel opens in it, over the whole screen, with the others of
// its gallery. In the app pinned to an iPhone's home screen a file with no preview opens in it too, by its name: there
// the page has no back button, and iOS keeps the page's own links, downloads included, inside it. Pinned, a file goes
// to the share sheet instead of a download, which iOS opens only right after a tap: the file is fetched as the viewer
// opens, and its button turns on once it is ready. The panel's own viewer offers its file the same way (`offerFile`).
import { standalone } from "./browser.js";
import { answered, fetchFailed, sayFailure } from "./connection.js";
import { closeDialog, openDialog } from "./dialogs.js";
import { request } from "./requests.js";

const canShareFiles = (() => {
	try {
		return navigator.canShare?.({ files: [new File([""], "a.txt", { type: "text/plain" })] }) === true;
	} catch {
		return false;
	}
})();
const shareFiles = standalone && canShareFiles;
const imageViewer = () => document.getElementById("image-viewer");

/**
 * Points a viewer's download button at the file, or, in the pinned app, its share button, which turns on once the
 * file is fetched; `file` on the share button is that fetch, a promise of a File, which is also returned. Something
 * that is not a file to download (`downloadable` false) hides both.
 */
export function offerFile(box, url, name, downloadable = true) {
	const download = box.querySelector("[data-viewer-download]");
	const share = box.querySelector("[data-viewer-share]");
	download.href = url;
	download.download = name;
	download.setAttribute(
		"aria-label",
		(download.dataset.label ?? "").replace("{name}", () => name),
	);
	download.hidden = !downloadable || shareFiles;
	share.hidden = !downloadable || !shareFiles;
	share.disabled = true;
	share.file = undefined;
	if (!downloadable || !shareFiles) {
		return undefined;
	}
	const current = request(url)
		.then(answered)
		.then((response) => response.blob())
		.then((blob) => new File([blob], name, { type: blob.type }));
	share.file = current;
	current.then(
		() => {
			if (share.file === current) {
				share.disabled = false;
			}
		},
		(error) => {
			console.error("could not fetch the file to share", error);
			fetchFailed(error);
		},
	);
	return current;
}

document.addEventListener("click", async (event) => {
	const share = event.target.closest?.("[data-viewer-share]");
	if (!share) {
		return;
	}
	try {
		const file = await share.file;
		if (file) {
			await navigator.share({ files: [file] });
		}
	} catch (error) {
		// Closing the share sheet without picking anything is not an error.
		if (error?.name !== "AbortError") {
			console.error("share failed", error);
			sayFailure("share");
		}
	}
});

// The pictures of the gallery the viewer was opened from, and which of them it shows: a picture on its own has none.
let viewerGallery = [];
let viewerIndex = 0;

/** Shows `link`'s picture, or file, in the viewer: its caption or name, its credit, and its place in its gallery. */
function showInViewer(link, image) {
	const viewer = imageViewer();
	const name = (image ? link.dataset.viewImage : link.dataset.viewFile) ?? "";
	const title = (image && link.dataset.caption) || name;
	const picture = viewer.querySelector("[data-viewer-image]");
	picture.hidden = !image;
	picture.src = image ? link.href : "";
	picture.alt = title;
	const failed = viewer.querySelector("[data-viewer-failed]");
	failed.hidden = true;
	viewer.querySelector("[data-viewer-name]").textContent = image ? title : "";
	viewer.querySelector("[data-viewer-file]").hidden = image;
	viewer.querySelector("[data-viewer-file-name]").textContent = name;
	const credit = viewer.querySelector("[data-viewer-credit]");
	credit.textContent = (image && link.dataset.credit) || "";
	credit.hidden = credit.textContent === "";
	const count = viewer.querySelector("[data-viewer-count]");
	const browsing = viewerGallery.length > 1;
	count.hidden = !browsing;
	count.textContent = browsing
		? (count.dataset.label ?? "")
				.replace("{index}", String(viewerIndex + 1))
				.replace("{count}", String(viewerGallery.length))
		: "";
	for (const button of viewer.querySelectorAll("[data-viewer-step]")) {
		const target = viewerIndex + Number(button.dataset.viewerStep);
		button.hidden = !browsing || target < 0 || target >= viewerGallery.length;
	}
	const offered = offerFile(viewer, link.href, name);
	offered?.catch(() => {
		// The picture says it itself (below); a file has only its button, which stays off.
		if (!image && viewer.querySelector("[data-viewer-share]").file === offered) {
			failed.hidden = false;
		}
	});
	viewer.setAttribute("aria-label", title);
}

// A picture that does not come says so in its place: a browser would show nothing at all, on black. Closed, the viewer
// has none to wait for.
imageViewer()
	?.querySelector("[data-viewer-image]")
	.addEventListener("error", ({ target: picture }) => {
		if (picture.getAttribute("src") !== "") {
			picture.hidden = true;
			imageViewer().querySelector("[data-viewer-failed]").hidden = false;
		}
	});

/**
 * Opens `link`'s picture in the viewer, or its file in the pinned app; says whether it did. Outside that app, a file
 * with no preview downloads the browser's way.
 */
export function openImageViewer(link, image) {
	if (!imageViewer() || !(image || shareFiles)) {
		return false;
	}
	// A picture of a gallery opens with the others in reach, those its grid sums up as "+N" included.
	const gallery = image ? link.closest(".gallery") : null;
	viewerGallery = gallery ? [...gallery.querySelectorAll("a[data-view-image]")] : [];
	viewerIndex = Math.max(0, viewerGallery.indexOf(link));
	showInViewer(link, image);
	openDialog(imageViewer());
	return true;
}

/** Goes `by` pictures further in the viewer's gallery, and nowhere past its first or last. */
function stepViewer(by) {
	const next = viewerGallery[viewerIndex + by];
	if (next) {
		viewerIndex += by;
		showInViewer(next, true);
	}
}

// A tap anywhere but on the picture, the bar, the arrows or a notice closes the image viewer, as the system's own viewers
// do.
imageViewer()?.addEventListener("click", (event) => {
	const step = event.target.closest?.("[data-viewer-step]");
	if (step) {
		stepViewer(Number(step.dataset.viewerStep));
	} else if (!event.target.closest?.(".image-viewer-bar, [data-viewer-image], [data-viewer-file], .toaster")) {
		closeDialog(imageViewer());
	}
});
imageViewer()?.addEventListener("keydown", (event) => {
	if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
		event.preventDefault();
		stepViewer(event.key === "ArrowRight" ? 1 : -1);
	}
});
// A swipe across goes to the next or the previous picture; one finger only, so a pinch still zooms.
let viewerTouch;
imageViewer()?.addEventListener(
	"touchstart",
	(event) => {
		viewerTouch = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : undefined;
	},
	{ passive: true },
);
imageViewer()?.addEventListener("touchend", (event) => {
	const end = event.changedTouches[0];
	if (!viewerTouch || !end || event.touches.length > 0) {
		return;
	}
	const across = end.clientX - viewerTouch.x;
	const down = end.clientY - viewerTouch.y;
	viewerTouch = undefined;
	if (Math.abs(across) > 50 && Math.abs(across) > Math.abs(down)) {
		stepViewer(across < 0 ? 1 : -1);
	}
});
// A closed viewer stops loading its image, and forgets its gallery.
imageViewer()?.addEventListener("close", () => {
	imageViewer().querySelector("[data-viewer-image]").src = "";
	viewerGallery = [];
});

// --- Carousels -------------------------------------------------------------------------------------------------
// Where the conversation is narrow, a gallery is a carousel the reader swipes (styles/app.css): its dots follow the
// picture in view. Scroll events do not bubble, so one listener catches them on the way down, for every gallery a
// snapshot brings in later too.
document.addEventListener(
	"scroll",
	(event) => {
		const gallery = event.target instanceof Element ? event.target : null;
		if (!gallery?.classList.contains("gallery")) {
			return;
		}
		const shown = Math.round(gallery.scrollLeft / Math.max(1, gallery.clientWidth));
		const dots = gallery.parentElement?.querySelector(".gallery-dots")?.children ?? [];
		for (const [index, dot] of [...dots].entries()) {
			dot.toggleAttribute("data-active", index === shown);
		}
	},
	{ capture: true, passive: true },
);
