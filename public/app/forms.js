// Forms: whether the person has changed one since the server sent it, so a live update or a reload knows to wait,
// whether it answers a card, and whether what it posted succeeded or was refused.
import { SIGN_IN_ENDED } from "./requests.js";

/** Whether the person changed `field` from what the server sent. */
export function changed(field) {
	return field.type === "checkbox" || field.type === "radio"
		? field.checked !== field.defaultChecked
		: field.value !== field.defaultValue;
}

/**
 * Whether form `form` holds what is not saved: a field changed from what the server sent, or a refusal shown, at its
 * field or, when no field is its own, in an alert.
 */
export function unsaved(form) {
	return (
		form.querySelector('[aria-invalid="true"], [role="alert"]:not([hidden])') !== null ||
		[...form.querySelectorAll("input, textarea")].some(changed) ||
		[...form.querySelectorAll("option")].some((option) => option.selected !== option.defaultSelected)
	);
}

/** Whether `status` is a refusal of the app's own, whose answer says why: a 4xx, but for a sign-in that ended. */
export const refused = (status) => status >= 400 && status < 500 && status !== SIGN_IN_ENDED;

/** Whether `element` is a form that answers a card waiting for the person: a question's, or an approval's. */
export const isAnswerForm = (element) => element?.matches?.("form[data-ask]") === true;

/**
 * Whether the request an `htmx:afterRequest` event ends succeeded. One answered with HX-Redirect, as the draft page's
 * first message and a new project are, has no `successful` in htmx's response info: its status says.
 */
export function succeeded({ detail }) {
	const status = detail.xhr?.status ?? 0;
	return detail.successful ?? (status >= 200 && status < 300);
}
