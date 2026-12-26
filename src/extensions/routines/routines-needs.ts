// What the routines need of the app they are in.

import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
	Conversation,
	ConversationId,
	DocumentReader,
	EntryId,
	SettledSubmissionRecord,
	ToolExecutionApi,
	Tx,
} from "@earendil-works/pi-durable";
import type { Language } from "../../shared/language.ts";
import type { Audience } from "./routine-readers.ts";
import type { Limit } from "./routines.ts";

/** What a conversation has of the routines: who reads it, its project, whether it is shared, and whether it is a run's. */
type RoutinesPlace = { audience: Audience; project: number | undefined; shared: boolean; run: boolean };

/** A project a routine's runs go in: its name, and whether it is the family's. */
type RoutineProject = { title: string; family: boolean };

/** What the app gives for the routines. People are known by their address. */
export type RoutinesNeeds = {
	/** The family's time zone, which the rules' times are in. */
	timeZone: string;
	/** The Harness clock. */
	now: () => number;
	/** The app's own conversation, inside a commit: it owns the clocks and the runs, and is never deleted. */
	home: (tx: Tx) => Promise<ConversationId>;

	/** What conversation `id` has of the routines, as `read` has it: whoever reads it reaches those routines. */
	placeOf: (read: Pick<DocumentReader, "snapshot">, id: ConversationId, context: Context) => Promise<RoutinesPlace>;
	/** Whether `person` reads conversation `id` now: never one that is deleted. */
	reads: (person: string, id: ConversationId) => Promise<boolean>;
	/** Inside a commit, whether the family reads conversation `id`, as that commit reads it. */
	isShared: (tx: Tx, id: ConversationId) => Promise<boolean>;
	/**
	 * Inside a commit, before its first table write, whether conversation `id` is deleted, or lives off one that is: a
	 * routine made there then doesn't name it.
	 */
	isForgotten: (tx: Tx, id: ConversationId) => Promise<boolean>;
	/** The projects `audience` reads, as `read` has them, by id: `undefined` for any other, and for a note that is none. */
	projectsFor: (
		read: Pick<DocumentReader, "snapshot">,
		audience: Audience,
		context: Context,
	) => Promise<(id: number) => RoutineProject | undefined>;
	/**
	 * Whether project `id` is the family's, as `read` has it, whoever asks: it tells whose its routines are, never what
	 * it is called. `undefined` when there is no such project.
	 */
	isFamilyProject: (
		read: Pick<DocumentReader, "snapshot">,
		id: number,
		context: Context,
	) => Promise<boolean | undefined>;
	/** What each person is called, as `read` has it. */
	names: (read: Pick<DocumentReader, "snapshot">, context: Context) => Promise<(person: string) => string>;

	/** Refuses, by throwing, a name that is none of the models' entries. */
	checkEntry: (name: string) => void;
	/** Inside a commit, the entry picked for conversation `id`: `undefined` when nobody picked one. */
	pickedEntry: (tx: Tx, id: ConversationId) => Promise<string | undefined>;
	/** The entry picked for conversation `id` when it is offered no more: `undefined` otherwise. */
	missingEntry: (id: ConversationId) => Promise<string | undefined>;

	/**
	 * Who said yes to the call that `api` is, and what it then does: what the tool's rule of `routineApprovals` made of
	 * their choice (`choose`). `undefined` when nobody did, whatever the reason: the call then changes nothing.
	 */
	allowed: (
		api: Pick<ToolExecutionApi, "memo">,
		context: Context,
	) => Promise<{ by: string; runs: JsonValue } | undefined>;
	/** Whether conversation `id`, a run's, waits on a person's answer to a card. */
	waitsOnAnswer: (id: ConversationId) => Promise<boolean>;
	/** The first question conversation `id`'s turn waits on, when it asked one: a card to allow a call has none. */
	questionWaiting: (id: ConversationId) => Promise<string | undefined>;
	/** Settles, as "rests", once conversation `id`'s turn waits on its cards alone; never, once `signal` is aborted. */
	untilRest: (id: ConversationId, signal: AbortSignal) => Promise<"rests">;
	/**
	 * Inside a commit, before its first table write, whether conversation `id`'s turn still waits on its cards alone: not
	 * once a person answered, or wrote back.
	 */
	stillRests: (tx: Tx, id: ConversationId) => Promise<boolean>;
	/** Who answered a card in conversation `id`, by their addresses. */
	answeredIn: (id: ConversationId) => Promise<ReadonlySet<string>>;

	/**
	 * Inside the commit that opens a run, make the run's conversation: `owner`'s, whom it acts as, named `title`, on the
	 * models' entry `entry` (the default without one), a run of routine `routine`. It is in project `project` while that
	 * is one. The whole family reads it when `family` says so, or when that project is the family's: it is then given
	 * none of its owner's own connectors.
	 */
	openConversation: (
		tx: Tx,
		run: {
			routine: number;
			title: string;
			owner: string;
			family: boolean;
			project: number | undefined;
			entry: string | undefined;
		},
	) => Promise<ConversationId>;
	/** Whether a run may still speak in conversation `id`: not once it is deleted. */
	isOpen: (id: ConversationId) => Promise<boolean>;
	/** What the model reads before a message sent at `at`, a conversation's first: when it was. */
	sentLine: (at: number) => string;
	/**
	 * Whether a limit keeps a run's message from the model, before it is sent: which one, the message then kept in
	 * `conversation` under a notice, once however many times it is asked (`requestId`). `payer` is who the run is
	 * counted to, the family when it is `undefined`.
	 */
	keptFromModel: (
		conversation: Conversation,
		payer: string | undefined,
		message: { requestId: string; entry: { kind: string; data: JsonValue } },
	) => Promise<Limit | undefined>;
	/** The limit that stopped the run at answer `from` of `conversation`, as the notice after it says; or `undefined`. */
	limitAfter: (conversation: Conversation, from: EntryId, context: Context) => Promise<Limit | undefined>;
	/**
	 * Says in `conversation`, in `language`, why message `text` got no answer, once however many times it is called;
	 * nothing when it got one.
	 */
	explainUnanswered: (
		conversation: Conversation,
		settled: SettledSubmissionRecord,
		text: string,
		language: Language,
	) => Promise<void>;
	/** Sums up, in `language`, what the turn from message `from` to answer `to` did: for the page alone. */
	recapTurn: (conversation: Conversation, from: EntryId, to: EntryId, language: Language) => Promise<void>;
	/** How the turn from message `from` to answer `to` ended: failed, with its error, or with its last text's first line. */
	turnEnd: (
		conversation: Conversation,
		from: EntryId,
		to: EntryId,
	) => Promise<{ failed: boolean; error: string | undefined; line: string | undefined }>;
	/**
	 * The `reason` that turn gave with its call of `tool`, on one line, when it made one that did not fail: empty for a
	 * call that gave none, `undefined` without a call.
	 */
	reasonOf: (conversation: Conversation, from: EntryId, to: EntryId, tool: string) => Promise<string | undefined>;
	/**
	 * Inside the commit that records how a run went, keep its conversation `id` out of everyone's lists, unless someone
	 * wrote in it meanwhile.
	 */
	hideRun: (tx: Tx, id: ConversationId) => Promise<void>;
	/**
	 * Notify about conversation `id` each person `told` names, on each of their devices, in the device's language: only
	 * those who read it, and have no page that shows it now. `urgent` for what waits for them.
	 */
	notify: (
		id: ConversationId,
		told: (person: string) => boolean,
		notice: (language: Language) => { title: string; body: string; urgent: boolean },
	) => Promise<void>;
};
