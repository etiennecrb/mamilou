// What the pages' forms are made of: why a save was refused, a field with its label, a line of text, a switch, the
// Save and Cancel of a form sent in place of what it edits, and the pencil that asks for one.

import type { Child } from "hono/jsx";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { PencilIcon } from "./icons.tsx";

/** Why a change was refused, in the form it was typed in or at the top of the page it was made on. */
export function ErrorAlert({ error }: { error?: string }) {
	if (error === undefined) {
		return null;
	}
	return (
		<div class="alert" data-variant="destructive" role="alert">
			<section>{error}</section>
		</div>
	);
}

/** A save that was refused: what each field of its form read, by name, and why it was. */
export type RefusedSave = { typed: Readonly<Record<string, string>>; error: string };

/**
 * What starts the name of the hidden field that keeps what a field of a note's form read when the form was opened, or,
 * for its long text, a mark of it.
 */
export const WAS = "was-";

/** One control of a form, with its label and an optional hint under it. */
export function Field({
	id,
	label,
	hint,
	class: kind,
	children,
}: {
	/** The control's own id. */
	id: string;
	label: string;
	hint?: string;
	/** A class of its own beside `form-field`, for a field some choices hide. */
	class?: string;
	children: Child;
}) {
	return (
		<div class={kind === undefined ? "form-field" : `form-field ${kind}`}>
			<label class="label" for={id}>
				{label}
			</label>
			{children}
			{hint !== undefined && <p class="text-xs text-muted-foreground">{hint}</p>}
		</div>
	);
}

/**
 * A line of text of a note's or a project's details: one with a `max` cannot be left empty. It goes with what it read
 * when the form was opened (`WAS`), so a save changes only the lines changed there. After a save `refused`, it reads
 * what was typed.
 */
export function LineField({
	id,
	name,
	label,
	value,
	refused,
	max,
	hint,
	autofocus,
}: {
	id: string;
	name: string;
	label: string;
	value: string;
	refused?: RefusedSave;
	max?: number;
	hint?: string;
	autofocus?: boolean;
}) {
	const was = `${WAS}${name}`;
	return (
		<div class="grid gap-2">
			<label class="label" for={id}>
				{label}
			</label>
			<input type="hidden" name={was} value={refused?.typed[was] ?? value} />
			<input
				class="input"
				id={id}
				name={name}
				value={refused?.typed[name] ?? value}
				required={max !== undefined}
				maxlength={max}
				autocomplete="off"
				autofocus={autofocus}
			/>
			{hint !== undefined && <p class="text-muted-foreground text-sm">{hint}</p>}
		</div>
	);
}

/**
 * The end of a form the server sent in place of what it edits: Save, and Cancel, which gets that part of the page
 * again from `cancel`. The part is what the form's own answer replaces, unless `swap` names another.
 */
export function EditFooter({
	cancel,
	swap = {},
	language,
}: {
	cancel: string;
	swap?: { "hx-target"?: string; "hx-swap"?: string };
	language: Language;
}) {
	return (
		<footer class="flex gap-2">
			<button class="btn" data-size="sm" type="submit">
				{t(language, "save")}
			</button>
			<button class="btn" data-variant="ghost" data-size="sm" type="button" hx-get={cancel} {...swap}>
				{t(language, "cancel")}
			</button>
		</footer>
	);
}

/** A switch. With `post`, it posts as it changes, and its answer changes nothing on the page: it already says it. */
export function Switch({
	id,
	name = "on",
	value,
	on,
	disabled,
	describedBy,
	post,
}: {
	id: string;
	name?: string;
	value?: string;
	on: boolean;
	disabled?: boolean;
	/** The id of the words that say more than its label. */
	describedBy?: string;
	post?: string;
}) {
	return (
		<input
			id={id}
			class="input"
			type="checkbox"
			// biome-ignore lint/a11y/useAriaPropsForRole: Basecoat's switch is a native checkbox, whose checked state is the switch's.
			role="switch"
			name={name}
			value={value}
			checked={on}
			disabled={disabled}
			aria-describedby={describedBy}
			{...(post === undefined ? {} : { "hx-post": post, "hx-trigger": "change", "hx-swap": "none" })}
		/>
	);
}

/**
 * The pencil at the end of a line of text (a note's title or summary, a file's description), which fetches its form
 * (`get`) in place of `target`.
 */
export function InlineEdit({ get, target, label }: { get: string; target: string; label: string }) {
	return (
		<button
			class="btn inline-edit"
			data-variant="ghost"
			type="button"
			hx-get={get}
			hx-target={target}
			hx-swap="outerHTML"
			aria-label={label}
			data-tooltip={label}
			data-side="bottom"
			data-align="center"
		>
			<PencilIcon />
		</button>
	);
}
