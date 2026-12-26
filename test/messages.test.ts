// The kinds of messages and of cards as the app gives them to the conversations: every kind anything stores is described
// or left out on purpose, and each is read as it is by a title, a notice, a fork, the ledger and the judge of a call.
import "./instance.ts";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { MESSAGE_KINDS, messages, typedIn } from "../src/agent/messages.ts";
import { STORED_NAMES } from "../src/agent/stored-names.ts";
import { MESSAGE } from "../src/extensions/conversations/message-model.ts";
import { noticeTexts } from "../src/extensions/conversations/texts.ts";
import { t } from "../src/i18n.ts";
import { namesIn } from "./names.ts";

const OWNER = "ann@family";
const LEO = "leo@family";

/** The entries that are no message: the model never reads them, and they start no run. */
const NO_MESSAGE = new Set([
	// The conversations' own: a line under a message for its reader, and the short names of an answer's steps.
	"conversations.notice",
	"conversations.steps-recap",
	// What a person answered on a card, while the call that asked waited for it.
	"approvals.answer",
	"questions.reply",
]);

/** The kinds that became another when the app started on them (`stored-owners.ts`): nothing reads them any more. */
const CONVERTED = new Set(["calendar.decision", "library.grant", "routines.decision"]);

test("every kind of entry the app stores, or finds stored, is described, or is no message", () => {
	const stored = new Set([
		...namesIn(resolve(import.meta.dirname, "..")).messages.keys(),
		...Object.values(STORED_NAMES.entries).filter((kind) => !CONVERTED.has(kind)),
	]);
	const described = MESSAGE_KINDS.map(({ kind }) => kind);
	assert.equal(new Set(described).size, described.length, "each is described once");
	assert.deepEqual([...stored].sort(), [MESSAGE, ...described, ...NO_MESSAGE].sort());
});

/** What a reader makes of an entry: `quote` is a notice's, `typed` the judge's, `payer` in a conversation of Ann's. */
type Read = {
	text: string;
	quote: string;
	answersCard: boolean;
	payer: string | undefined;
	typed: string | undefined;
};

const MODEL = "What the model reads";
const routine = {
	routine: 2,
	title: "Weather",
	prompt: "Say the weather.",
	rule: { every: "day", at: "07:00" },
	due: 1,
};

/** Each kind with what an entry of it keeps, and how it reads. */
const READS: { kind: string; data: unknown; read: Read }[] = [
	{
		kind: MESSAGE,
		data: { text: "Hi", files: [], by: LEO },
		read: { text: "Hi", quote: "Hi", answersCard: false, payer: LEO, typed: "Hi" },
	},
	{
		kind: "routines.message",
		data: { ...routine, family: false, by: LEO },
		read: { text: "Weather", quote: "Weather", answersCard: false, payer: OWNER, typed: "Say the weather." },
	},
	{
		kind: "routines.message",
		data: { ...routine, family: true, by: LEO },
		read: { text: "Weather", quote: "Weather", answersCard: false, payer: undefined, typed: "Say the weather." },
	},
	{
		kind: "cliquet-apps.screen-message",
		data: { call: "c1", app: "plan", text: "I moved a chair", by: LEO },
		read: { text: "I moved a chair", quote: "I moved a chair", answersCard: false, payer: LEO, typed: undefined },
	},
	{
		kind: "questions.answer",
		data: {
			call: "c1",
			answers: [
				{ question: "When?", picked: ["Monday", "Tuesday"], text: "" },
				{ question: "Where?", picked: [], text: "At home" },
			],
			by: LEO,
		},
		read: { text: MODEL, quote: "Monday, Tuesday · At home", answersCard: true, payer: LEO, typed: undefined },
	},
	// One kind for the other cards, which its tool tells apart.
	{
		kind: "approvals.decision",
		data: {
			call: "c1",
			tool: "calendar_create",
			answer: "once",
			choice: [0],
			outcome: { action: "create", events: [{ title: "Swim" }, { title: "Judo" }] },
		},
		read: { text: MODEL, quote: "Swim, Judo", answersCard: true, payer: OWNER, typed: undefined },
	},
	{
		kind: "approvals.decision",
		data: {
			call: "c1",
			tool: "library_request",
			answer: "once",
			choice: ["lease.pdf"],
			outcome: { allowed: ["lease.pdf"], refused: ["will.pdf"], gone: ["old.pdf"] },
			by: LEO,
		},
		read: { text: MODEL, quote: "lease.pdf, will.pdf, old.pdf", answersCard: true, payer: LEO, typed: undefined },
	},
	{
		kind: "approvals.decision",
		data: {
			call: "c1",
			tool: "schedule_delete",
			answer: "refuse",
			outcome: { action: "delete", approved: false, title: "Bins" },
			by: LEO,
		},
		read: { text: "Bins", quote: "Bins", answersCard: true, payer: LEO, typed: undefined },
	},
	{
		kind: "approvals.decision",
		data: { call: "c1", tool: "note_edit", answer: "once", by: LEO },
		read: { text: MODEL, quote: MODEL, answersCard: true, payer: LEO, typed: undefined },
	},
	// An answer the app couldn't read as it started: a message of Pi's own, with what it kept.
	{
		kind: "pi.user",
		data: { call: "c1", action: "create", by: LEO },
		read: { text: MODEL, quote: MODEL, answersCard: true, payer: LEO, typed: undefined },
	},
	// A kind nobody described, as of a version after this one, reads as the model does.
	{
		kind: "garden.watered",
		data: { call: "c1", by: LEO },
		read: { text: MODEL, quote: MODEL, answersCard: true, payer: LEO, typed: undefined },
	},
];

test("a message of each kind says what it says, answers a card and is paid as its kind does", () => {
	assert.deepEqual(
		new Set(MESSAGE_KINDS.map(({ kind }) => kind).filter((kind) => !READS.some((read) => read.kind === kind))),
		new Set(),
	);
	for (const { kind, data, read } of READS) {
		const content = `<context>\nSent on Monday.\n</context>\n${MODEL}`;
		const entry = { id: 1, kind, data, model: [{ role: "user", content, timestamp: 1 }] } as unknown as EntryRecord;
		const found: Read = {
			text: messages.textOf(entry),
			quote: messages.quoteOf({ entry: entry as never, content }),
			answersCard: messages.decidesCard(entry),
			payer: messages.payerOf(entry, OWNER),
			typed: typedIn(entry),
		};
		assert.deepEqual(found, read, kind);
		assert.equal(messages.openingTitle(entry), read.text, kind);
	}
	const noted = { id: 1, kind: "conversations.notice", data: { text: "No answer." } } as unknown as EntryRecord;
	assert.equal(messages.openingTitle(noted), undefined, "what is no message gives no title");
	assert.equal(messages.decidesCard(noted), false);
});

test("a limit's notice is stored in the words the page has for it in English", () => {
	for (const [code, text] of Object.entries(noticeTexts)) {
		assert.equal(text, t("en", code as keyof typeof noticeTexts));
	}
});
