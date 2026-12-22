// A form as the server sent it: whether the person has changed it since, so a live update knows to wait (notes.js).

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
