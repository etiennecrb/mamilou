// The Apps page: deleting an app asks for its name again, in the page's one dialog, which its menu item opens
// (`data-dialog-open`) and this fills with the app; the dialog posts and closes once the page's content came back.

import { closeDialog } from "./dialogs.js";

const dialog = () => document.getElementById("app-delete-dialog");

document.addEventListener("click", (event) => {
	const item = event.target.closest?.("[data-app-delete]");
	const box = dialog();
	if (!item || !box) {
		return;
	}
	const form = box.querySelector("[data-app-delete-form]");
	form.elements.app.value = item.dataset.appDelete;
	form.elements.confirm.value = "";
	const detail = box.querySelector("[data-app-delete-detail]");
	detail.textContent = (detail.dataset.template ?? "").replace("{name}", item.dataset.appName ?? "");
	// After the dialog opened, by the generic trigger: the field takes the focus.
	queueMicrotask(() => form.elements.confirm.focus());
});

document.addEventListener("htmx:afterRequest", (event) => {
	if (event.detail.successful && event.detail.elt?.hasAttribute?.("data-app-delete-form")) {
		closeDialog(dialog());
	}
});
