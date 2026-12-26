// What the conversations ask of the rest of the app, whoever brings it (`ConversationsNeeds`).

import type {
	AgentState,
	Conversation,
	ConversationId,
	EntryId,
	JsonObject,
	Submission,
	Tx,
} from "@earendil-works/pi-durable";
import type { Charge } from "../../shared/complete.ts";
import type { Language } from "../../shared/language.ts";
import type { HandOver } from "./artifacts.ts";
import type { StoredFile } from "./files.ts";
import type { MessageKinds } from "./message-kinds.ts";
import type { NoteChangeShown } from "./message-model.ts";
import type { CallKinds, Limit } from "./steps.ts";

/** What one person sees of the notes: the project a note is, by its id, and what each conversation changed. */
type PersonNotes = {
	project: (id: number | undefined) => { id: number; title: string; family: boolean } | undefined;
	/** The names of the notes conversation `id` changed. */
	changedIn: (id: ConversationId) => string[];
};

export type ConversationsNeeds = {
	/** What reads the messages of every kind the extensions put in a conversation. */
	messages: MessageKinds;
	/** Which calls show as a card, and which show their result in the answer. */
	calls: CallKinds;
	/** The owner's address: theirs are the threads from before people, and a limit's notice to them says where to raise it. */
	owner: string;
	/** What each person, by address, is called, and their picture, by its hash, as they are now. */
	people: () => Promise<(person: string) => { name: string; picture: string | undefined }>;
	/** What a conversation with no name yet is called, on a page or for the model. */
	untitled: (language: Language) => string;
	/** What `person` sees of the notes, as they are now, in `language`. */
	notesOf: (person: string, language: Language) => Promise<PersonNotes>;
	/**
	 * For any project note, whoever sees it, whether it is the family's: `undefined` for no note, and for one that is no
	 * project. As the notes are when it is asked.
	 */
	familyProjects: () => Promise<(id: number | undefined) => boolean | undefined>;
	/** Inside a commit, take the files of its project's library out of conversation `id`, which leaves the project. */
	leaveProject: (tx: Tx, id: ConversationId) => Promise<void>;
	/**
	 * Inside a commit, before its first table write, delete threads `ids` for everyone (`deletionOf`), with what else is
	 * kept of them. The conversations that were there until now, whose runs are stopped once it is stored.
	 */
	deleteThreads: (tx: Tx, ids: readonly ConversationId[]) => Promise<ConversationId[]>;
	/** Give a new conversation of `person`'s its connectors: those `switches` turn on or off, by id, and their choices. */
	startConnectors: (person: string, id: ConversationId, switches: Readonly<Record<string, boolean>>) => Promise<void>;
	/** Give a conversation the library, or take it away. */
	giveLibrary: (conversation: Conversation, on: boolean) => Promise<void>;
	/**
	 * Set conversation `id`'s agent to what its connectors' switches and its person's choices give now, before a message
	 * of theirs goes.
	 */
	syncConnectors: (id: ConversationId) => Promise<void>;
	/** The cards a conversation's turn waits on until someone answers. */
	cards: {
		/** Whether conversation `id`'s turn is at rest on its cards: it waits then, as when it is over, and nothing runs. */
		rests: (id: ConversationId) => Promise<boolean>;
		/** What the calls that wait for an answer in conversation `id` show on their cards, by the call. */
		waiting: (id: ConversationId) => Promise<ReadonlyMap<string, JsonObject>>;
		/**
		 * Inside a commit, the cards the turn under way in conversation `id` waits on: how to close them, for the input
		 * that commit admits, and whether nothing else of that turn goes on (`rests`). `undefined` when none is open. For an
		 * input that starts a run `apart`, a turn at rest ends with its cards, before another request to the model.
		 */
		open: (tx: Tx, id: ConversationId) => Promise<{ rests: boolean; close: (apart: boolean) => void } | undefined>;
		/** Told after a commit that may have closed cards of conversation `id`: their calls end, and the turn goes on, or ends. */
		closed: (id: ConversationId) => Promise<void>;
	};
	/** What the others keep of a conversation, in a fork of it: each inside the commit that makes the fork. */
	fork: {
		/** Give conversation `to`, which Pi Durable did not fork, all `from` was given and allowed, its switches among them. */
		copyGiven: (tx: Tx, from: ConversationId, to: ConversationId) => Promise<void>;
		/** The same with what `from` cost: a fork has it already. */
		copySpend: (tx: Tx, from: ConversationId, to: ConversationId) => Promise<void>;
		/** Forget the tools the source of branch `id` was allowed: it asks for them again. */
		forgetAllowed: (tx: Tx, id: ConversationId) => Promise<void>;
		/** Forget what fork `id` saw of the notes, which `changedNotes` then reads again from its history. */
		forgetNotes: (tx: Tx, id: ConversationId) => Promise<void>;
		/** Give fork `to` the extensions of `from` as they are now, not as they were where it starts. */
		inherit: (tx: Tx, from: ConversationId, to: ConversationId) => Promise<void>;
		/** Withdraw from fork `id` the tools a routine's run alone is offered. */
		endRun: (tx: Tx, id: ConversationId) => Promise<void>;
	};
	/** Whether a conversation with this agent is offered a routine's run's tools: its run has not ended. */
	offersRunTools: (agent: AgentState | undefined) => boolean;
	/** What the model reads that a step with tool `name` did, in the app's words: `undefined` for a tool it has none for. */
	stepLabel: (name: string) => string | undefined;
	/**
	 * Whether tool `name` changes something beyond its conversation, or may: an answer that called it is not asked again,
	 * which would do it twice.
	 */
	changesElsewhere: (name: string) => boolean;
	/** How the assistant hands a file over from the workspace. */
	handOver: HandOver;
	/** Whether `person` was removed from the family and their removal is not over: nothing more is made for them. */
	leaving: (person: string) => Promise<boolean>;
	/** The family's limits. */
	limits: {
		/**
		 * Inside a commit, what keeps an input `person` pays for (the family, without one) in conversation `id` from the
		 * model, when something does.
		 */
		refusalIn: (tx: Tx, id: ConversationId, person: string | undefined) => Promise<Limit | undefined>;
		/** Settles once every response stored so far is counted: awaited before a limit is asked for. */
		recorded: () => Promise<void>;
	};
	/** What the request that names conversation `id` is charged with. */
	chargeTitle: (id: ConversationId) => Charge;
	/** What a recap in conversation `id` is charged with: who wrote `message`, which its turn answers, pays for it. */
	chargeRecap: (id: ConversationId, message: EntryId) => Charge;
	/** The tool that reads the clock, which a recap leaves out beside others. */
	clockTool: string;
	/**
	 * What changed, since `conversation` last saw them, in the notes it saw: `lines` tell the model, before the person's
	 * words, none when nothing did, and `shown` the transcript. `saw` records that it was told, inside the commit that
	 * places the message that tells it, whether anything changed or not.
	 */
	changedNotes: (conversation: Conversation) => Promise<{
		lines: readonly string[];
		shown: NoteChangeShown[];
		saw: (tx: Tx) => Promise<void>;
	}>;
	/**
	 * Watch for the answer to input `submission` of `conversation`, until it ends: `person`, who sent it, hears how it
	 * ended, in `language`, and one that gets no answer leaves a notice, which may quote `text`, what the input says. It
	 * returns at once.
	 */
	watchAnswer: (
		conversation: Conversation,
		submission: Submission,
		text: string,
		language: Language,
		person: string,
	) => void;
	/**
	 * The task a routine's run is, by its kind, and what its input names: the conversation it runs in, by field, and the
	 * fields `erased` from it once the run is over and that conversation is erased.
	 */
	runTask: { kind: string; conversation: string; erased: readonly string[] };
	/**
	 * Inside the commit that lists `files`, which `person` sent at `at`, in conversation `id`, before its first table
	 * write: keep them for the other conversations of its project, when it is in one. `language` is the person's.
	 */
	keepInProject: (
		tx: Tx,
		id: ConversationId,
		files: readonly StoredFile[],
		sent: { at: number; person: string },
		language: Language,
	) => Promise<void>;
};
