// Notifications on this device. A device turns them on in Settings (src/extensions/notifications/push.ts): the browser subscribes at its
// push service with the app's key, and hands the subscription to the app, which sends there. Every page hands it over
// again, which changes nothing unless the push service changed it, the language changed, or a device the family shares
// changed hands. An iPhone or iPad offers them only in the app on the Home Screen, and asks for permission only on a
// tap.
import { standalone } from "./browser.js";
import { newRequestId } from "./composer.js";
import { answered, fetchFailed, pageStream, serviceWorker } from "./connection.js";
import { request } from "./requests.js";
import { view } from "./view.js";

const appleMobile =
	/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const pushSupported = Boolean(serviceWorker) && "serviceWorker" in navigator && "PushManager" in window;
const pushBox = () => document.querySelector("[data-push]");
/** The service worker's registration, once it is ready: notifications need it. */
let pushRegistration;

/** The app's own POST of `fields`, with htmx's header, which every write needs. */
function postFields(path, fields, init = {}) {
	return request(path, {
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

// What fails is said in Settings, which are open, by the line that says how it went (`syncPush`); that Mamilou cannot be
// reached, or that the sign-in ended, by the page's toast too (`fetchFailed`).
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

// Drawn again with a page the reader goes to (app/navigate.js), Settings say nothing of this device.
document.addEventListener("live:drawn", ({ target }) => target.dataset.shellPart === "settings" && syncPush());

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
	let subscription;
	try {
		// Subscribing asks for permission, which iOS allows only during the tap: nothing is awaited before it.
		subscription = await pushRegistration.pushManager.subscribe({
			userVisibleOnly: true,
			applicationServerKey: keyBytes(pushBox().dataset.push),
		});
		await sendSubscription(subscription);
		await syncPush();
	} catch (error) {
		console.error("could not turn notifications on", error);
		fetchFailed(error, true);
		// The app would send nothing to a subscription it was not told of: without it, Settings says they are off.
		await subscription?.unsubscribe().catch(() => undefined);
		// Permission refused, or the prompt dismissed: Settings says so by itself, or offers to try again.
		await syncPush(error?.name === "NotAllowedError" ? undefined : "failed");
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
		fetchFailed(error, true);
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
		fetchFailed(error, true);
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

// --- Being read ----------------------------------------------------------------------------------------------
// The page tells the app which conversation it shows, so that its answers notify nobody reading it: when it opens, is
// shown or hidden, when its stream connects, and every minute while it shows. It shows one at a time: saying the next
// one says the last one no longer shows. A page that cannot say so before a phone puts it to sleep stops counting after
// two minutes.
/** The address of the conversation the page shows, if it shows one. */
let conversationPath;
const readingPage = newRequestId();
const READING_MS = 60_000;
let readingTimer;

/** Says which conversation the page shows as its view opens. */
export function syncReading() {
	const { path } = view().dataset;
	if (/^\/c\/\d+$/.test(path)) {
		conversationPath = path;
		sayReading();
	} else {
		sayReading(false);
		conversationPath = undefined;
	}
}

function sayReading(shown = document.visibilityState === "visible") {
	clearTimeout(readingTimer);
	if (!conversationPath) {
		return;
	}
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

document.addEventListener("visibilitychange", () => sayReading());
document.addEventListener("live:open", (event) => {
	if (pageStream(event)) {
		sayReading();
	}
});
addEventListener("pagehide", () => sayReading(false));
addEventListener("pageshow", (event) => {
	if (event.persisted) {
		sayReading();
	}
});
