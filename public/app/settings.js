// Settings: its sections' tabs, the profile picture, the theme, and notifications on this device.
import { standalone } from "./browser.js";
import { newRequestId } from "./composer.js";
import { answered, fetchFailed, onConversationPage, serviceWorker, tellServiceWorker } from "./connection.js";
import { openDialog } from "./dialogs.js";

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
	// A 4xx is the app's refusal; no answer, or a server error, gets the toast every request gets.
	if (form.matches?.("[data-picture-form]") && status >= 400 && status < 500) {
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
const themeButtons = document.querySelectorAll("[data-theme-set]");

export function applyTheme(mode) {
	document.documentElement.dataset.theme = mode;
	window.syncThemeClass?.();
	for (const button of themeButtons) {
		button.setAttribute("aria-pressed", button.dataset.themeSet === mode ? "true" : "false");
	}
}

for (const button of themeButtons) {
	button.addEventListener("click", () => {
		const mode = button.dataset.themeSet;
		if (!mode) {
			return;
		}
		// biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is not available in Safari.
		document.cookie = `theme=${mode}; Path=/; Max-Age=31536000; SameSite=Lax`;
		applyTheme(mode);
		tellServiceWorker();
	});
}

// --- Language ------------------------------------------------------------------------------------------------
// The language is a link the server answers by coming back to `next`, the address the page was opened at. Where the
// page is now may differ: the Notes page's address follows the note open in its panel (panel.js).
document.addEventListener("click", (event) => {
	const link = event.target.closest?.('a[href^="/lang/"]');
	if (link) {
		link.search = new URLSearchParams({ next: location.pathname }).toString();
	}
});

// --- Notifications -------------------------------------------------------------------------------------------
// A device turns them on in Settings (src/agent/push.ts): the browser subscribes at its push service with the app's
// key, and hands the subscription to the app, which sends there. Every page hands it over again, which changes nothing
// unless the push service changed it, the language changed, or a device the family shares changed hands. An iPhone or
// iPad offers them only in the app on the Home Screen, and asks for permission only on a tap.
const appleMobile =
	/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const pushSupported = Boolean(serviceWorker) && "serviceWorker" in navigator && "PushManager" in window;
const pushBox = () => document.querySelector("[data-push]");
/** The service worker's registration, once it is ready: notifications need it. */
let pushRegistration;

/** The app's own POST of `fields`, with htmx's header, which every write needs. */
function postFields(path, fields, init = {}) {
	return fetch(path, {
		method: "POST",
		headers: { "HX-Request": "true" },
		body: new URLSearchParams(fields),
		...init,
	}).then(answered);
}

/** A base64url key as the bytes `pushManager.subscribe` takes. */
function keyBytes(key) {
	const base64 = key.replace(/-/g, "+").replace(/_/g, "/");
	return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (char) => char.charCodeAt(0));
}

/** Hands `subscription` to the app, by the names its JSON gives its parts. */
function sendSubscription(subscription) {
	const { endpoint, keys } = subscription.toJSON();
	return postFields("/push/devices", { endpoint, p256dh: keys?.p256dh ?? "", auth: keys?.auth ?? "" });
}

/** What Settings says of notifications on this device. */
async function pushState() {
	if (!pushSupported) {
		return appleMobile && !standalone ? "install" : "unsupported";
	}
	if (Notification.permission === "denied") {
		return "denied";
	}
	const subscription = await pushRegistration?.pushManager.getSubscription();
	return subscription && Notification.permission === "granted" ? "on" : "off";
}

/** Shows Settings' lines and buttons for `state`, and the line that says how `result` went, if any. */
async function syncPush(result) {
	const state = await pushState().catch(() => "unsupported");
	const box = pushBox();
	if (!box) {
		return;
	}
	for (const element of box.querySelectorAll("[data-push-when]")) {
		element.hidden = !element.dataset.pushWhen.split(" ").includes(state);
	}
	for (const element of box.querySelectorAll("[data-push-result]")) {
		element.hidden = element.dataset.pushResult !== result;
	}
}

/** Whether `subscription` was made with the app's key: a database started anew has another one. */
function madeWithKey(subscription) {
	const key = pushBox()?.dataset.push;
	const made = subscription.options?.applicationServerKey;
	if (!key || !made) {
		return true;
	}
	const bytes = new Uint8Array(made);
	const wanted = keyBytes(key);
	return bytes.length === wanted.length && bytes.every((byte, index) => byte === wanted[index]);
}

if (pushSupported) {
	navigator.serviceWorker.ready
		.then(async (registration) => {
			pushRegistration = registration;
			closeNotifications();
			const subscription = await registration.pushManager.getSubscription();
			if (subscription && !madeWithKey(subscription)) {
				// The app cannot sign for it any more: drop it, so turning notifications on makes one that works.
				await subscription.unsubscribe();
			} else if (subscription && Notification.permission === "granted") {
				await sendSubscription(subscription);
			}
		})
		.catch((error) => console.error("notifications not ready", error))
		.finally(() => syncPush());
} else {
	syncPush();
}

async function turnPushOn() {
	try {
		// Subscribing asks for permission, which iOS allows only during the tap: nothing is awaited before it.
		const subscription = await pushRegistration.pushManager.subscribe({
			userVisibleOnly: true,
			applicationServerKey: keyBytes(pushBox().dataset.push),
		});
		await sendSubscription(subscription);
		await syncPush();
	} catch (error) {
		console.error("could not turn notifications on", error);
		// Permission refused, or the prompt dismissed: Settings says so by itself, or offers to try again.
		await syncPush(error?.name === "NotAllowedError" ? undefined : "failed");
		if (error instanceof TypeError) {
			fetchFailed(error);
		}
	}
}

async function turnPushOff() {
	try {
		const subscription = await pushRegistration?.pushManager.getSubscription();
		if (subscription) {
			await postFields("/push/devices/remove", { endpoint: subscription.endpoint });
			await subscription.unsubscribe();
		}
		await syncPush();
	} catch (error) {
		console.error("could not turn notifications off", error);
		await syncPush("failed");
		fetchFailed(error);
	}
}

/** Sends this device a notification, through the app and its push service, after handing over its subscription. */
async function testPush() {
	try {
		const subscription = await pushRegistration?.pushManager.getSubscription();
		if (!subscription) {
			await syncPush();
			return;
		}
		await sendSubscription(subscription);
		await postFields("/push/test", { endpoint: subscription.endpoint });
		await syncPush("sent");
	} catch (error) {
		console.error("test notification failed", error);
		await syncPush("failed");
		// A push service's refusal is the app's answer, said in Settings; no answer at all is said by the toast too.
		if (error?.status === undefined) {
			fetchFailed(error);
		}
	}
}

document.addEventListener("click", (event) => {
	if (event.target.closest?.("[data-push-on]")) {
		turnPushOn();
	} else if (event.target.closest?.("[data-push-off]")) {
		turnPushOff();
	} else if (event.target.closest?.("[data-push-test]")) {
		testPush();
	}
});

// A conversation's page tells the app while it shows, so that its answers notify nobody reading it: when it is shown or
// hidden, when its stream connects, and every minute while it shows. A page that cannot say so before a phone puts it
// to sleep stops counting after two minutes.
const conversationPath = onConversationPage() ? location.pathname : undefined;
const readingPage = newRequestId();
const READING_MS = 60_000;
let readingTimer;

function sayReading(shown = document.visibilityState === "visible") {
	if (!conversationPath) {
		return;
	}
	clearTimeout(readingTimer);
	if (shown) {
		readingTimer = setTimeout(sayReading, READING_MS);
		closeNotifications();
	}
	postFields(`${conversationPath}/reading`, { page: readingPage, shown: String(shown) }, { keepalive: true }).catch(
		() => undefined,
	);
}

/** Closes the notifications about the conversation this page shows: it is being read. */
function closeNotifications() {
	if (!conversationPath || document.visibilityState !== "visible") {
		return;
	}
	const tag = `c${conversationPath.slice("/c/".length)}`;
	pushRegistration?.getNotifications({ tag }).then(
		(shown) => {
			for (const notification of shown) {
				notification.close();
			}
		},
		() => undefined,
	);
}

sayReading();
document.addEventListener("visibilitychange", () => sayReading());
// The page's own stream, not the note pane's, says the conversation is shown (pageStream in connection.js).
document.addEventListener("htmx:sseOpen", (event) => {
	if (event.target === document.body) {
		sayReading();
	}
});
addEventListener("pagehide", () => sayReading(false));
addEventListener("pageshow", (event) => {
	if (event.persisted) {
		sayReading();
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
