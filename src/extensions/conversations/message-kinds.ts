// What the messages of a conversation say and who has the runs they start, whatever put them there: a person's message,
// an older one that answered a card, a scheduled run's, a screen's. Each kind another extension brings is described
// (`MessageKind`), and the app gives the list once (`messageKinds`): a title, a notice that quotes a message, a search, a
// fork and the ledger all read through what that makes. A person's own message (`conversations.message`) needs no
// description, and a kind nobody described says what the model reads of it.

import { contentText } from "@earendil-works/pi-ai";
import type { EntryRecord, InboxItem, InputEntry, UserInput } from "@earendil-works/pi-durable";
import { withoutContext } from "../../shared/text.ts";
import { isMessageEntry, MESSAGE, type MessageData } from "./message-model.ts";
import { firstMessage } from "./steps.ts";
import { titleFrom } from "./title.ts";
import { byOf } from "./transcript.ts";

/** Whose a run is that starts from a message no person wrote: the conversation's owner's, or the family's. */
type RunOf = "owner" | "family";

/** A kind of message that another extension puts in a conversation: its functions read what an entry of it keeps. */
export type MessageKind = {
	kind: string;
	/** What it says, for a title and a search; `undefined`, or giving that, when it is what the model reads of it. */
	text: ((data: unknown) => string | undefined) | undefined;
	/** What it says, for a notice that quotes it; `undefined`, or giving that, when it is what the model reads of it. */
	quote: ((data: unknown) => string | undefined) | undefined;
	/** Whether one that names a call is the answer to that call's card, sent as a message. */
	answersCard: boolean;
	/** Whose the run it starts is; `undefined` when it is whoever wrote it. */
	runOf: ((data: unknown) => RunOf) | undefined;
};

/** What a message says, for its title and notices: its text, or the names of its files when it has only files. */
export function summaryOf(message: { text: string; files: readonly { name: string }[] }): string {
	return message.text === "" ? message.files.map((file) => file.name).join(", ") : message.text;
}

/** An input to the model: the entry it is placed as, or will be, and what the model reads. */
export type Input = { entry?: InputEntry; content: UserInput };

/** A queued item, not a write, as the input it is. */
export const inputOf = ({ entry, content }: Extract<InboxItem, { content: unknown }>): Input => ({
	entry,
	content: content as UserInput,
});

/** An entry as far as whose its run is goes: its kind, and what it keeps. */
type Started = Readonly<{ kind: string; data?: unknown }>;

export type MessageKinds = ReturnType<typeof messageKinds>;

/** What reads every message, those of `kinds` as they are described. */
export function messageKinds(kinds: readonly MessageKind[]) {
	const known = new Map(kinds.map((kind) => [kind.kind, kind]));

	/** What a person's entry says: a message's text, or its files' names, else as its kind says. */
	function textOf(entry: EntryRecord): string {
		if (entry.kind === MESSAGE) {
			return summaryOf(entry.data as MessageData);
		}
		const text = known.get(entry.kind)?.text?.(entry.data);
		if (text !== undefined) {
			return text;
		}
		const message = firstMessage(entry, "user");
		return message === undefined ? "" : withoutContext(contentText(message.content, " "));
	}

	/**
	 * Who has the run that input `entry` starts, as the entry says: the person who wrote it or, for one its kind says is
	 * nobody's, the conversation's owner or the family. `undefined` when it names nobody.
	 */
	function startedBy(entry: Started | undefined): { person: string } | { routine: RunOf } | undefined {
		const runOf = entry === undefined ? undefined : known.get(entry.kind)?.runOf;
		if (runOf !== undefined) {
			return { routine: runOf(entry?.data) };
		}
		const person = byOf(entry);
		return person === undefined ? undefined : { person };
	}

	/**
	 * Who pays the run input `entry` starts in a conversation of `owner`'s: whoever `startedBy` says, `undefined` for
	 * the family, and `owner` when it names nobody.
	 */
	function payerOf(entry: Started | undefined, owner: string): string | undefined {
		const started = startedBy(entry);
		if (started !== undefined && "routine" in started) {
			return started.routine === "family" ? undefined : owner;
		}
		return started?.person ?? owner;
	}

	return {
		textOf,
		startedBy,
		/**
		 * The title an entry gives its conversation until the model has named it: the first line of what the person wrote.
		 * `undefined` when the entry is no message, or one with no words.
		 */
		openingTitle: (entry: EntryRecord): string | undefined =>
			isMessageEntry(entry) ? titleFrom(textOf(entry)) || undefined : undefined,
		/** What the person said with an input, for a notice that quotes it, in their words or the page's. */
		quoteOf({ entry, content }: Input): string {
			if (entry?.kind === MESSAGE) {
				return summaryOf(entry.data as MessageData);
			}
			const quote = entry === undefined ? undefined : known.get(entry.kind)?.quote?.(entry.data);
			return quote ?? withoutContext(contentText(content, " "));
		},
		/** Whether an entry is a person's answer to a card as a message of its own, from before the cards waited in their turn. */
		decidesCard(entry: Pick<EntryRecord, "kind" | "data" | "model">): boolean {
			const { call } = (entry.data ?? {}) as { call?: unknown };
			return isMessageEntry(entry) && known.get(entry.kind)?.answersCard !== false && typeof call === "string";
		},
		payerOf,
		/**
		 * Whether input `entry` may be read in the run `first` started, in a conversation of `owner`'s: one of the person
		 * that run is for. Another's must not run with their rights, nor on their budget, nor anyone's in the family's own.
		 */
		joins: (entry: Started | undefined, first: Started | undefined, owner: string): boolean =>
			payerOf(entry, owner) === payerOf(first, owner),
	};
}
