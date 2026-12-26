// The cards a turn waits on until someone answers: the calls its extensions keep asleep meanwhile. Read by the pages,
// which draw them, and by the app, for which a turn at rest on its cards is not one at work: nothing spins, the sidebar
// says it is the reader's turn, and the people who wait for it are told.

import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	type CommitPublication,
	type ConversationId,
	type Harness,
	LiveDoc,
	type LiveState,
} from "@earendil-works/pi-durable";
import { AskedCalls, type AskedState, openCalls } from "../extensions/approvals/cards.ts";

/** What says which cards are open in a conversation: its run, and the calls that asked. */
type Kept = { live: LiveState | undefined; asked: AskedState | undefined };

/** The calls of a conversation that wait for an answer, by id. */
export function openCardsIn({ live, asked }: Kept): ReadonlySet<string> {
	return new Set(openCalls(asked, live).keys());
}

/** Whether a conversation's turn is at rest: nothing of it goes on, but for cards that wait for an answer. */
export function restsIn(kept: Kept): boolean {
	const open = openCardsIn(kept);
	return open.size > 0 && (kept.live?.tools ?? []).every((slot) => slot.status === "done" || open.has(slot.callId));
}

/** What a page's view keeps of them, among its documents: Pi Durable's view holds its own alone. */
type Docs = { readonly docs: Readonly<Record<string, unknown>> };

const ASKED = AskedCalls.definition.kind;

/** `view` with what the calls that asked keep, `asked`, for a page to draw their cards from. */
export function withAsked<View extends Docs>(view: View, asked: AskedState | undefined): View {
	return asked === undefined ? view : { ...view, docs: { ...view.docs, [ASKED]: asked } };
}

/** What a page's view says of its open cards. */
export function keptIn({ docs }: Docs): Kept {
	return { live: docs["pi.live"] as LiveState | undefined, asked: docs[ASKED] as AskedState | undefined };
}

/** Whether a run is going, which shows the Stop button: not one at rest, which waits for the person as when it is over. */
export function isBusy(view: Docs): boolean {
	const kept = keptIn(view);
	return kept.live?.run !== undefined && !restsIn(kept);
}

/** What the cards of the calls that asked show, by the call: a call that waits, or runs, has no result to say it. */
export function waitingDetails(view: Docs): ReadonlyMap<string, unknown> {
	return new Map(Object.entries(keptIn(view).asked?.calls ?? {}).map(([call, { details }]) => [call, details]));
}

/** The open conversations' cards, read from what is stored and followed as it changes. */
export function openCards(harness: Harness, onCommit: (listener: (publication: CommitPublication) => void) => void) {
	/** What the last commits said of each conversation with a run, and whether it was at rest then. */
	const followed = new Map<ConversationId, Kept & { rests: boolean }>();
	const listeners = new Set<(id: ConversationId) => void>();

	async function read(id: ConversationId): Promise<Kept> {
		const [live, asked] = await Promise.all([
			harness.snapshot(LiveDoc, id, context),
			harness.snapshot(AskedCalls, id, context),
		]);
		return { live, asked };
	}

	onCommit((publication) => {
		const changed = new Set<ConversationId>();
		for (const change of publication.changes) {
			if (change.type !== "document" || change.conversationId === undefined) {
				continue;
			}
			const id = change.conversationId;
			const { kind } = change.record;
			if (kind !== LiveDoc.definition.kind && kind !== ASKED) {
				continue;
			}
			const kept = followed.get(id) ?? { live: undefined, asked: undefined, rests: false };
			const value = change.kind === "change" ? change.value : undefined;
			followed.set(
				id,
				kind === ASKED ? { ...kept, asked: value as AskedState } : { ...kept, live: value as LiveState },
			);
			changed.add(id);
		}
		for (const id of changed) {
			const kept = followed.get(id);
			if (kept === undefined) {
				continue;
			}
			const rests = restsIn(kept);
			followed.set(id, { ...kept, rests });
			if (rests && !kept.rests) {
				for (const listener of listeners) {
					listener(id);
				}
			}
			if (kept.live !== undefined && kept.live.run === undefined) {
				followed.delete(id);
			}
		}
	});

	return {
		/** Whether conversation `id`'s turn is at rest on its cards. */
		rests: async (id: ConversationId): Promise<boolean> => restsIn(await read(id)),
		/** What conversation `id` keeps of the calls that asked, for its page (`withAsked`). */
		asked: async (id: ConversationId): Promise<AskedState | undefined> => harness.snapshot(AskedCalls, id, context),
		/** Follow the runs the last process left, before they go on: a card it showed already is not a new one. */
		async resume(ids: Iterable<ConversationId>): Promise<void> {
			for (const id of ids) {
				const kept = await read(id);
				followed.set(id, { ...kept, rests: restsIn(kept) });
			}
		},
		/** Settles, as "rests", once conversation `id`'s turn is at rest on its cards; never, once `signal` is aborted. */
		async untilRest(id: ConversationId, signal: AbortSignal): Promise<"rests"> {
			const heard = Promise.withResolvers<"rests">();
			const listener = (rested: ConversationId) => {
				if (rested === id) {
					heard.resolve("rests");
				}
			};
			listeners.add(listener);
			signal.addEventListener("abort", () => listeners.delete(listener), { once: true });
			// At rest already, as a run a restart left there is.
			if (restsIn(await read(id))) {
				heard.resolve("rests");
			}
			return heard.promise;
		},
		/** Call `listener` after the commit that puts a conversation's turn at rest on its cards. */
		onRest(listener: (id: ConversationId) => void): void {
			listeners.add(listener);
		},
	};
}

export type OpenCards = ReturnType<typeof openCards>;
