// Question cards: when one can be sent, and answering from the keyboard.
import { isAnswerForm } from "./forms.js";

/** Whether `field` answers something: an option picked, or words typed. */
const filled = (field) =>
	field.type === "radio" || field.type === "checkbox"
		? field.checked
		: field.type === "text" && field.value.trim() !== "";

// --- Send ------------------------------------------------------------------------------------------------------
// A card's Send waits for an answer: an option picked or words typed. The server draws it disabled, and every
// transcript update draws it again, so it is set after each one too.
export function syncAsk() {
	for (const form of document.querySelectorAll("form[data-ask]")) {
		const send = form.querySelector("[data-ask-send]");
		if (send) {
			send.disabled = ![...form.elements].some(filled);
		}
	}
}

document.addEventListener("input", (event) => {
	if (isAnswerForm(event.target.form)) {
		syncAsk();
	}
});

// --- Keys ------------------------------------------------------------------------------------------------------
// 1 to 9 pick an option of the question that has focus, and Enter sends a card whose every question has an answer. Only
// while focus is in the card, or nowhere on the page, then on the latest open card: never while typing, in the composer
// or in a card's own words, and never under a dialog.

/** Whether keys typed in `element` are words: a field to type in. */
const typing = (element) =>
	element.matches?.(
		"textarea, select, [contenteditable]:not([contenteditable=false]), input:not([type]), input[type=text]",
	) === true;

/**
 * The option a key picks, 1 to 9, or 0 for none: its digit, or its place on the digit row, whose unshifted keys on a
 * French keyboard are & é " ' ( and the rest.
 */
const digitOf = (event) =>
	Number(/^[1-9]$/.test(event.key) ? event.key : (/^Digit([1-9])$/.exec(event.code)?.[1] ?? 0));

const OPEN_CARD = '.ask[id^="question-"]:not([data-state="closed"])';

const answered = (question) => [...question.querySelectorAll("input")].some(filled);

/** The card keys go to, and the question that has focus there, if any; none while focus is elsewhere. */
function target() {
	const active = document.activeElement;
	if (active === null || active === document.body) {
		const cards = document.querySelectorAll(`#entries ${OPEN_CARD}`);
		return { card: cards[cards.length - 1], question: undefined };
	}
	if (typing(active)) {
		return {};
	}
	return { card: active.closest(OPEN_CARD) ?? undefined, question: active.closest(".ask-question") ?? undefined };
}

const questionsOf = (card) => [...card.querySelectorAll(".ask-question")];

/** The option a digit names in `card`: of the question that has focus, else of the first with no answer yet. */
function optionAt(card, question, digit) {
	const questions = questionsOf(card);
	const asked = question ?? questions.find((candidate) => !answered(candidate)) ?? questions[0];
	return asked?.querySelectorAll(".ask-option")[digit - 1];
}

/** Picks `option`. A lone question's sends as it is pressed: a key picks it only, and Enter or a tap sends it. */
function pick(option) {
	const input = option.querySelector("input");
	if (input) {
		input.checked = input.type === "checkbox" ? !input.checked : true;
		input.dispatchEvent(new Event("input", { bubbles: true }));
		input.dispatchEvent(new Event("change", { bubbles: true }));
	}
	(input ?? option).focus();
}

document.addEventListener("keydown", (event) => {
	if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) {
		return;
	}
	const { card, question } = document.querySelector("dialog[open]") ? {} : target();
	if (!card) {
		return;
	}
	const digit = digitOf(event);
	if (digit > 0) {
		const option = optionAt(card, question, digit);
		if (option) {
			event.preventDefault();
			pick(option);
		}
		return;
	}
	// Enter on a button, a link or a fold is its own press.
	if (event.key !== "Enter" || event.shiftKey || event.target.matches?.("button, a, summary")) {
		return;
	}
	const send = card.querySelector("form.ask-form[data-ask] [data-ask-send]");
	if (send) {
		event.preventDefault();
		if (!send.disabled && questionsOf(card).every(answered)) {
			send.form.requestSubmit(send);
		}
	}
});
