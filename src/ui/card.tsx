// What the cards of a turn share (`cards.tsx`): the line and the form of one that waits on the person, the shape of one
// that asks them to allow or refuse something, and the record a closed one keeps.

import type { Child } from "hono/jsx";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { CheckIcon } from "./icons.tsx";

/**
 * The line atop a card that waits on the person: an amber dot and "Your turn", the attention every open card shares.
 * An answered card drops it and keeps only its record.
 */
export function YourTurn({ language }: { language: Language }) {
	return (
		<p class="ask-turn">
			<span class="ask-turn-dot" aria-hidden="true" />
			{t(language, "yourTurn")}
		</p>
	);
}

/** What an open card is: its element's id and class, its call's id, and where its answer is sent. */
type Open = { id: string; kind?: "approval" | "calendar" | "grant"; call: string; post: string; language: Language };

/** A card that waits on the person: one form, which says what call it answers. */
export function OpenCard({ id, kind, call, post, language, children }: Open & { children: Child }) {
	return (
		<div class={kind === undefined ? "ask" : `ask ${kind}`} id={id}>
			<YourTurn language={language} />
			<form class="ask-form" data-ask data-refusal="" hx-post={post} hx-swap="none">
				<input type="hidden" name="call" value={call} />
				{children}
			</form>
		</div>
	);
}

/** A button of a card's footer: the value it posts as the decision, and its words. */
type Choice = { value: string; label: string };

/**
 * An open card the person allows or refuses: what it asks, how to answer, a warning when the conversation read the web
 * before it asked (`web`), what it would do (`children`), then the two answers.
 */
export function DecisionCard({
	title,
	hint,
	web,
	refuse,
	approve,
	destructive = false,
	children,
	...open
}: Open & {
	title: string;
	hint: string;
	web: boolean;
	refuse: Choice;
	approve: Choice;
	/** Whether approving takes something away. */
	destructive?: boolean;
	children: Child;
}) {
	return (
		<OpenCard {...open}>
			<fieldset class="ask-question">
				<legend class="ask-title">{title}</legend>
				<p class="ask-hint">{hint}</p>
				{web && <p class="ask-hint grant-web">{t(open.language, "grantWeb")}</p>}
				{children}
			</fieldset>
			<footer class="ask-footer">
				<button class="btn" data-variant="outline" data-size="sm" type="submit" name="decision" value={refuse.value}>
					{refuse.label}
				</button>
				<button
					class="btn"
					data-variant={destructive ? "destructive" : undefined}
					data-size="sm"
					type="submit"
					name="decision"
					value={approve.value}
				>
					{approve.label}
				</button>
			</footer>
		</OpenCard>
	);
}

/** What a closed card offered, the person's picks marked. */
export function OfferedList({
	offered,
	language,
}: {
	offered: readonly { label: string; picked: boolean }[];
	language: Language;
}) {
	return (
		<ul class="ask-asked">
			{offered.map(({ label, picked }) => (
				<li data-picked={picked ? "true" : undefined}>
					<span class="ask-mark">{picked && <CheckIcon />}</span>
					<span>
						{label}
						{picked && <span class="sr-only">{` (${t(language, "askPicked")})`}</span>}
					</span>
				</li>
			))}
		</ul>
	);
}

/** A closed card of changes, to the calendar or to a routine: each as it was proposed, those done marked. */
export function ChangeRecord({
	id,
	title,
	changes,
}: {
	id: string;
	title: string;
	changes: readonly { done: boolean; what: Child }[];
}) {
	return (
		<div class="ask calendar" id={id} data-state="closed">
			<p class="ask-title">{title}</p>
			<ul class="calendar-events">
				{changes.map(({ done, what }) => (
					<li data-picked={done ? "true" : undefined}>
						<span class="ask-mark">{done && <CheckIcon />}</span>
						<div class="calendar-record">{what}</div>
					</li>
				))}
			</ul>
		</div>
	);
}
