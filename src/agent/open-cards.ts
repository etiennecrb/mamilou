// The cards a turn waits on until someone answers: the calls its extensions keep asleep meanwhile. Read by the pages,
// which draw them, and by the app, for which a turn at rest on its cards is not one at work: nothing spins, the sidebar
// says it is the reader's turn, and the people who wait for it are told.

import { type Context, BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	type CommitPublication,
	type ConversationId,
	type DocumentReader,
	type Harness,
	type JsonObject,
	LiveDoc,
	type LiveState,
	type Tx,
} from "@earendil-works/pi-durable";
import { approvalCalls } from "../extensions/approvals/cards.ts";
import { questionCalls } from "../extensions/questions/ask.ts";
import { goesOn } from "../shared/run-steps.ts";
import {
	type Apart,
	closedCalls,
	endsTurn,
	type KeptCalls,
	openCalls,
	type WaitingCalls,
} from "../shared/waiting-calls.ts";

/** The calls that asked, of each extension that asks, by the kind of the document it keeps them in. */
const ASKED: ReadonlyMap<string, WaitingCalls> = new Map(
	[approvalCalls, questionCalls].map((calls) => [calls.keptIn, calls]),
);

/** What a conversation keeps of the calls that asked, by the kind of the document. */
export type AskedState = Readonly<Record<string, KeptCalls>>;

/** What says which cards are open in a conversation: its run, and the calls that asked. */
type Kept = { live: LiveState | undefined; asked: AskedState };

/** The calls of a conversation that wait for an answer, by id. */
export function openCardsIn({ live, asked }: Kept): ReadonlySet<string> {
	return new Set(Object.values(asked).flatMap(({ calls }) => [...openCalls(calls, live).keys()]));
}

/** Whether nothing of a turn whose run is `live` goes on, but for the calls `open`, some of which wait. */
function atRest(live: LiveState | undefined, open: ReadonlySet<string>): boolean {
	return open.size > 0 && (live?.tools ?? []).every((slot) => slot.status === "done" || open.has(slot.callId));
}

/** Whether a conversation's turn is at rest: nothing of it goes on, but for cards that wait for an answer. */
export function restsIn(kept: Kept): boolean {
	return atRest(kept.live, openCardsIn(kept));
}

/** What a page's view keeps of them, among its documents: Pi Durable's view holds its own alone. */
type Docs = { readonly docs: Readonly<Record<string, unknown>> };

/** `view` with what the calls that asked keep, `asked`, for a page to draw their cards from. */
export function withAsked<View extends Docs>(view: View, asked: AskedState): View {
	return { ...view, docs: { ...view.docs, ...asked } };
}

/** What a page's view says of its open cards. */
export function keptIn({ docs }: Docs): Kept {
	const asked = [...ASKED.keys()].flatMap((kind) => (docs[kind] === undefined ? [] : [[kind, docs[kind]]]));
	return { live: docs["pi.live"] as LiveState | undefined, asked: Object.fromEntries(asked) as AskedState };
}

/**
 * Whether a run is going, which shows the Stop button: not one that answered, nor one at rest, which waits for the person
 * as when it is over.
 */
export function isBusy(view: Docs): boolean {
	const kept = keptIn(view);
	return goesOn(kept.live) && !restsIn(kept);
}

/** What the cards of the calls `asked` keeps show, by the call: a call that waits, or runs, has no result to say it. */
export function detailsOf(asked: AskedState): ReadonlyMap<string, JsonObject> {
	const calls = Object.values(asked).flatMap((kept) => Object.entries(kept.calls ?? {}));
	return new Map(calls.map(([id, call]) => [id, (call as { details?: JsonObject }).details ?? {}]));
}

/** What the cards of the calls that asked show, by the call, in a page's view. */
export const waitingDetails = (view: Docs) => detailsOf(keptIn(view).asked);

/** What each extension that asks does with a message written back instead of an answer. */
type Asker = {
	/** Inside a commit, its cards open in a conversation, and what closes them with the message. */
	closing(tx: Tx, id: ConversationId): Promise<{ waiting: readonly string[]; close(apart?: Apart): void }>;
	/** After a commit, ends the calls whose cards a message closed. */
	wake(id: ConversationId): Promise<void>;
};

/** What `reader` has of conversation `id`'s run and of the calls that asked. */
async function keptNow(reader: Pick<DocumentReader, "snapshot">, id: ConversationId, context: Context): Promise<Kept> {
	const [live, asked] = await Promise.all([
		reader.snapshot(LiveDoc, id, context),
		Promise.all([...ASKED].map(async ([kind, calls]) => [kind, await calls.read(reader, id, context)] as const)),
	]);
	const kept = asked.flatMap(([kind, calls]) => (calls === undefined ? [] : [[kind, calls] as const]));
	return { live, asked: Object.fromEntries(kept) };
}

/**
 * Whether conversation `id`'s turn ends with the round that is over, as `reader` has it: a message of another person's
 * closed its cards, and starts a run of its own.
 */
export async function endsOnCards(
	reader: Pick<DocumentReader, "snapshot">,
	id: ConversationId,
	context: Context,
): Promise<boolean> {
	const { live, asked } = await keptNow(reader, id, context);
	return Object.values(asked).some(({ calls }) => endsTurn(calls, live));
}

/** The open conversations' cards, those of `askers`, read from what is stored and followed as it changes. */
export function openCards(
	harness: Harness,
	onCommit: (listener: (publication: CommitPublication) => void) => void,
	askers: readonly Asker[],
) {
	/** What the last commits said of each conversation with a run, and whether it was at rest then. */
	const followed = new Map<ConversationId, Kept & { rests: boolean }>();
	const listeners = new Set<(id: ConversationId) => void>();

	const askedIn = async (id: ConversationId) => (await read(id)).asked;
	const read = (id: ConversationId) => keptNow(harness, id, context);

	onCommit((publication) => {
		const changed = new Set<ConversationId>();
		for (const change of publication.changes) {
			if (change.type !== "document" || change.conversationId === undefined) {
				continue;
			}
			const id = change.conversationId;
			const { kind } = change.record;
			const calls = ASKED.get(kind);
			if (kind !== LiveDoc.definition.kind && calls === undefined) {
				continue;
			}
			const kept = followed.get(id) ?? { live: undefined, asked: {}, rests: false };
			const value = change.kind === "change" ? change.value : undefined;
			followed.set(
				id,
				calls === undefined
					? { ...kept, live: value as LiveState }
					: { ...kept, asked: { ...kept.asked, [kind]: calls.of(value) } },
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

	async function wake(id: ConversationId): Promise<void> {
		const { live, asked } = followed.get(id) ?? {};
		if (!Object.values(asked ?? {}).some(({ calls }) => closedCalls(calls, live).length > 0)) {
			return;
		}
		for (const asker of askers) {
			await asker.wake(id);
		}
	}

	return {
		/** Whether conversation `id`'s turn is at rest on its cards. */
		rests: async (id: ConversationId): Promise<boolean> => restsIn(await read(id)),
		/** What conversation `id` keeps of the calls that asked, for its page (`withAsked`). */
		asked: askedIn,
		/**
		 * Inside `tx`, the cards open in conversation `id`, for a message written back instead of an answer: `close` closes
		 * them with it, and `rests` says that nothing else of the turn goes on. `undefined` when none is open. Their calls
		 * end once `wake` tells them, after the commit (`waiting-calls.ts`), and a turn at rest with them, when the message
		 * is to be read `apart` from it.
		 */
		async closing(tx: Tx, id: ConversationId): Promise<{ rests: boolean; close(apart: boolean): void } | undefined> {
			const live = await tx.doc(LiveDoc, id);
			// Nothing waits in a turn that is over, and a commit that opens a document stores it.
			if (!goesOn(live)) {
				return undefined;
			}
			const cards = await Promise.all(askers.map((asker) => asker.closing(tx, id)));
			const open = new Set(cards.flatMap(({ waiting }) => waiting));
			if (open.size === 0) {
				return undefined;
			}
			const rests = atRest(live as LiveState, open);
			return {
				rests,
				close(apart) {
					const left = rests ? "ends" : "goesOn";
					for (const card of cards) {
						card.close(apart ? left : undefined);
					}
				},
			};
		},
		/** Tell the calls of conversation `id` whose cards a message closed. */
		wake,
		/**
		 * Follow the runs the last process left, before they go on: a card it showed already is not a new one, and a call
		 * whose card a message closed just before the app stopped is told.
		 */
		async resume(ids: Iterable<ConversationId>): Promise<void> {
			for (const id of ids) {
				const kept = await read(id);
				followed.set(id, { ...kept, rests: restsIn(kept) });
				await wake(id);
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
