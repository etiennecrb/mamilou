// The composer's menus: the switches of its "+", and the model picker right of it.
import { composer } from "./composer.js";
import { succeeded } from "./forms.js";

// The page's stream draws them again as what they offer changes elsewhere, but not over what the reader just picked: for
// a new chat, whose first message brings it, or in a conversation, while it is on its way.
document.addEventListener("live:before", (event) => {
	if (event.target.id === "composer-lead" && event.target.querySelector("[type=hidden]:enabled, .htmx-request")) {
		event.preventDefault();
	}
});

// --- The composer's switches ----------------------------------------------------------------------------------
// The "+" menu's switches, such as the library's: a draft's sets the hidden field its first message carries, sent only
// once flipped so an untouched one follows Settings, and a conversation's (`data-post`) posts at once. A switch is a
// menu item, so the menu's keys reach it. Basecoat's dropdown closes the menu on any item's click or Enter: a switch
// flips here instead, before the dropdown hears of it, so several can be flipped in one opening and focus stays where
// it is. Attach files, Escape and a tap outside still close the menu.
function flip(item) {
	const name = item.dataset.composerSwitch;
	const on = item.getAttribute("aria-checked") !== "true";
	item.setAttribute("aria-checked", on ? "true" : "false");
	const field = composer()?.elements[name];
	if (field) {
		field.value = on ? "on" : "off";
		field.disabled = false;
	}
	if (item.dataset.post) {
		// From the switch itself: htmx keeps one waiting request per element, and switches flipped quickly from one
		// element would drop all but the first and the last.
		htmx.ajax("POST", item.dataset.post, { source: item, values: { [name]: on ? "on" : "off" }, swap: "none" });
	}
}
// One whose change was refused, or lost on the way, goes back: a conversation never has more than its menu shows.
document.addEventListener("htmx:afterRequest", (event) => {
	const { elt: item, requestConfig } = event.detail;
	if (item.matches?.("[data-composer-switch]") && !succeeded(event)) {
		const asked = requestConfig.formData.get(item.dataset.composerSwitch);
		item.setAttribute("aria-checked", asked === "on" ? "false" : "true");
	}
});

document.addEventListener(
	"click",
	(event) => {
		const item = event.target.closest?.("[data-composer-switch]");
		if (item) {
			event.stopPropagation();
			flip(item);
		}
	},
	true,
);
// Enter or Space on the item the arrows reached, or on the switch a click left the focus on: flipped once, the key's
// own click on the focused button held back too.
document.addEventListener(
	"keydown",
	(event) => {
		if (event.key !== "Enter" && event.key !== " ") {
			return;
		}
		const menu = event.target.closest?.(".composer-menu");
		if (menu?.querySelector("#composer-menu-trigger")?.getAttribute("aria-expanded") !== "true") {
			return;
		}
		const item = menu.querySelector('[role="menu"] > .active') ?? event.target.closest('[role="menu"] > *');
		if (item?.matches("[data-composer-switch]")) {
			event.preventDefault();
			event.stopPropagation();
			flip(item);
		}
	},
	true,
);

// --- The composer's model picker ------------------------------------------------------------------------------
/** The entry `picker` names, and whether it stands in for one no longer offered. */
const entryOf = (picker) => ({
	name: picker.querySelector("[data-model-name]").textContent,
	standsIn: picker.querySelector(".composer-model-missing:not([hidden])") !== null,
});

/** Has `picker` name entry `name`, and tick it; its note shows when it `standsIn` for one no longer offered. */
function showEntry(picker, { name, standsIn }) {
	picker.querySelector("[data-model-name]").textContent = name;
	picker.querySelector(":scope > button").setAttribute(
		"aria-label",
		picker.dataset.label.replace("{entry}", () => name),
	);
	for (const option of picker.querySelectorAll("[data-model-option]")) {
		option.setAttribute("aria-checked", option.dataset.modelOption === name ? "true" : "false");
	}
	const note = picker.querySelector(".composer-model-missing");
	if (note) {
		const menu = picker.querySelector('[role="menu"]');
		note.hidden = !standsIn;
		if (standsIn) {
			menu.setAttribute("aria-describedby", note.id);
		} else {
			menu.removeAttribute("aria-describedby");
		}
	}
}

/** By picker, the click of its latest pick while that one is on its way, and the entry the server has until then. */
const picks = new WeakMap();

// The menu right of the "+" lists the entries of MODELS. Basecoat ticks the one picked and closes the menu; here the
// button takes its name, then a draft's hidden field, sent only once the person picks so an untouched draft follows
// `default`, carries it with the first message, and a conversation's pick posts at once. Picking the entry the button
// already names changes nothing, unless it stands in for one no longer offered, whose note then goes.
document.addEventListener("click", (event) => {
	const item = event.target.closest?.("[data-model-option]");
	const picker = item?.closest(".composer-model");
	if (!picker) {
		return;
	}
	const name = item.dataset.modelOption;
	const before = entryOf(picker);
	if (name === before.name && !before.standsIn) {
		return;
	}
	showEntry(picker, { name, standsIn: false });
	const field = composer()?.elements.model;
	if (field) {
		field.value = name;
		field.disabled = false;
	}
	if (picker.dataset.post) {
		picks.set(picker, { event, kept: picks.get(picker)?.kept ?? before });
		// From the picker itself, so picks made quickly one after another reach the server in order, the last one last.
		htmx.ajax("POST", picker.dataset.post, { source: picker, event, values: { model: name }, swap: "none" });
	}
});
// The latest pick refused, or lost on the way: the button goes back to the entry the server has, which answers next.
document.addEventListener("htmx:afterRequest", (event) => {
	const { elt: picker, requestConfig } = event.detail;
	const pick = picks.get(picker);
	if (!pick) {
		return;
	}
	const done = succeeded(event);
	if (done) {
		pick.kept = { name: requestConfig.formData.get("model"), standsIn: false };
	}
	if (requestConfig.triggeringEvent === pick.event) {
		picks.delete(picker);
		if (!done) {
			showEntry(picker, pick.kept);
		}
	}
});
