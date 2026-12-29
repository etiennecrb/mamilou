// Settings: its sections' tabs, the profile picture, the theme and the language. Notifications on this device have a
// module of their own (app/notifications.js).
import { tellServiceWorker } from "./connection.js";
import { openDialog } from "./dialogs.js";
import { refused } from "./forms.js";

// --- Profile picture ---------------------------------------------------------------------------------------
// A picture picked in Settings goes up as a small square drawn from it: its middle, at most PICTURE_SIZE pixels a
// side, as a JPEG. A phone's photo would be megabytes for a mark of a few dozen pixels, and drawing it again leaves
// its metadata behind, where it was taken among them. What the browser cannot draw (a HEIC photo on most desktops)
// says so under the buttons, and so does a picture the server refuses.
const PICTURE_SIZE = 256;

async function squarePicture(file) {
	// A data: URL, which the page's img-src allows, where a blob: one is refused. An <img> turns a photo the way its
	// camera says it was held.
	const image = new Image();
	image.src = await new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.addEventListener("load", () => resolve(reader.result));
		reader.addEventListener("error", () => reject(reader.error));
		reader.readAsDataURL(file);
	});
	await image.decode();
	const side = Math.min(image.naturalWidth, image.naturalHeight);
	const size = Math.min(PICTURE_SIZE, side);
	const canvas = document.createElement("canvas");
	canvas.width = size;
	canvas.height = size;
	const context = canvas.getContext("2d");
	// A JPEG has no transparency: what was transparent is white rather than black.
	context.fillStyle = "#fff";
	context.fillRect(0, 0, size, size);
	const left = (image.naturalWidth - side) / 2;
	const top = (image.naturalHeight - side) / 2;
	context.drawImage(image, left, top, side, side, 0, 0, size, size);
	const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
	if (!blob) {
		throw new Error("the picture could not be drawn");
	}
	return new File([blob], "picture.jpg", { type: "image/jpeg" });
}

function pictureRefused(form, refused) {
	const error = form.closest("#settings-picture")?.querySelector("[data-picture-error]");
	if (error) {
		error.hidden = !refused;
	}
}

document.addEventListener("click", (event) => {
	event.target.closest?.("[data-picture-pick]")?.form?.querySelector("[data-picture-input]")?.click();
});

document.addEventListener("change", (event) => {
	const input = event.target.closest?.("[data-picture-input]");
	const file = input?.files?.[0];
	if (!file || !input.form) {
		return;
	}
	squarePicture(file)
		.then((picture) => {
			const files = new DataTransfer();
			files.items.add(picture);
			input.files = files.files;
			pictureRefused(input.form, false);
			htmx.trigger(input.form, "submit");
		})
		.catch((error) => {
			console.error("picture not drawn", error);
			input.value = "";
			pictureRefused(input.form, true);
		});
});

document.addEventListener("htmx:afterRequest", (event) => {
	const form = event.detail.elt;
	const status = event.detail.xhr?.status ?? 0;
	// The app's refusal; no answer, a sign-in that ended or a server error gets the toast every request gets.
	if (form.matches?.("[data-picture-form]") && refused(status)) {
		pictureRefused(form, true);
	}
});

// --- Sections ------------------------------------------------------------------------------------------------
// Wider than a phone, Settings shows one section at a time, the one whose tab is selected (`data-active`, which the CSS
// reads only at that width, so a phone keeps them all one under the other); the arrows, Home and End move along the
// tabs, as Basecoat's tabs do.
function selectTab(tab, focus = false) {
	const list = tab.closest("[role=tablist]");
	for (const other of list.querySelectorAll("[role=tab]")) {
		const selected = other === tab;
		other.setAttribute("aria-selected", selected ? "true" : "false");
		other.tabIndex = selected ? 0 : -1;
		document.getElementById(other.getAttribute("aria-controls"))?.toggleAttribute("data-active", selected);
	}
	if (focus) {
		tab.focus();
	}
}

document.addEventListener("click", (event) => {
	const tab = event.target.closest?.("[data-settings-tabs] [role=tab]");
	if (tab) {
		selectTab(tab);
	}
});

const TAB_KEYS = { ArrowDown: 1, ArrowUp: -1 };
document.addEventListener("keydown", (event) => {
	const tab = event.target.closest?.("[data-settings-tabs] [role=tab]");
	if (!tab) {
		return;
	}
	const tabs = [...tab.closest("[role=tablist]").querySelectorAll("[role=tab]")];
	let next;
	if (event.key in TAB_KEYS) {
		next = tabs[(tabs.indexOf(tab) + TAB_KEYS[event.key] + tabs.length) % tabs.length];
	} else if (event.key === "Home") {
		next = tabs[0];
	} else if (event.key === "End") {
		next = tabs.at(-1);
	}
	if (next) {
		event.preventDefault();
		selectTab(next, true);
	}
});

// --- Theme ---------------------------------------------------------------------------------------------------
// Theme is a preference cookie, like language. Changing it is local and immediate: no request and no reload.
// public/theme.js owns what "system" means; this only records the choice and marks the pressed choice.
function applyTheme(mode) {
	document.documentElement.dataset.theme = mode;
	window.syncThemeClass?.();
	for (const button of document.querySelectorAll("[data-theme-set]")) {
		button.setAttribute("aria-pressed", button.dataset.themeSet === mode ? "true" : "false");
	}
}

/** Shows the theme picked, in another tab maybe: the cookie says it, as it does to the server for the next page. */
export function syncTheme() {
	applyTheme(/(?:^|; )theme=(light|dark)/.exec(document.cookie)?.[1] ?? "system");
}

document.addEventListener("click", (event) => {
	const mode = event.target.closest?.("[data-theme-set]")?.dataset.themeSet;
	if (!mode) {
		return;
	}
	// biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is not available in Safari.
	document.cookie = `theme=${mode}; Path=/; Max-Age=31536000; SameSite=Lax`;
	applyTheme(mode);
	tellServiceWorker();
});

// --- Language ------------------------------------------------------------------------------------------------
// The language is a link the server answers by coming back to `next`, the address the page was opened at. Where the
// page is now may differ: the Notes page's address follows the note open in its panel (panel.js).
document.addEventListener("click", (event) => {
	const link = event.target.closest?.('a[href^="/lang/"]');
	if (link) {
		link.search = new URLSearchParams({ next: location.pathname }).toString();
	}
});

// --- Coming back to Settings ----------------------------------------------------------------------------------
// A connector's sign-in comes back to `/#settings` (`/settings/connectors/callback`): Settings opens on its Connectors,
// their tab when wide and scrolled to them on a phone, where the person sees the connector connected, and the address
// loses its hash, so reloading does not open it again.
if (location.hash === "#settings") {
	const dialog = document.getElementById("settings-dialog");
	if (dialog !== null) {
		const connectors = document.getElementById("settings-connectors-tab");
		if (connectors !== null) {
			selectTab(connectors);
		}
		openDialog(dialog);
		document.getElementById("settings-connectors-panel")?.scrollIntoView({ block: "start" });
	}
	history.replaceState(null, "", location.pathname + location.search);
}
