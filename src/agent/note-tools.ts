// The notes' tools, and what they add to the prompt.

import type { Context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	defineExtension,
	defineTool,
	type Extension,
	type Harness,
	LiveDoc,
	type LiveState,
	section,
	type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import { arr, bool, int, obj, opt, str, unsafe } from "@earendil-works/pi-schema";
import { type Anchors, type ExcerptDetails, excerptText, locateExcerpt, type Miss, SHOW_NOTE_TOOL } from "./excerpt.ts";
import { changeSince, changesText, type NoteChange, type Seen } from "./note-changes.ts";
import type { NoteEdit } from "./note-edit.ts";
import {
	NOTE_EDIT_TOOL,
	NOTE_OPEN_TOOL,
	NOTE_SEARCH_TOOL,
	NOTE_STATES,
	NOTE_SUMMARY_MAX,
	NOTE_TITLE_MAX,
	type Note,
	type NoteDetails,
	type NoteState,
	type NotesData,
} from "./note-model.ts";
import { NoteError, noteOf, numberOf, quote } from "./note-names.ts";
import { notesPrompt, noteText, peoplePrompt, projectPrompt } from "./note-prompt.ts";
import { NOTE_SEARCH_PARAMETERS, searchNotes } from "./note-search.ts";
import { editNotes, Notes, NotesSeen, notesFor, projectNote, readNotes, readVersions, seeNote } from "./notes.ts";
import { type Audience, People } from "./people.ts";
import { plain } from "./stored.ts";
import { audienceOf, chatSource, Thread, threadOwner, threadState } from "./threads.ts";

const NOTE_REF =
	"The note: its title, another of its names, or its #number, as the index gives them. Family is a note too.";

/** What `note_edit` and `show_note` add to NOTE_REF (`refuseUnseenNumber`). */
const NUMBER_SEEN =
	"Its #number alone names only Family, this conversation's project, or a note you opened or wrote in this conversation.";

/**
 * Refuse the note of `data` that `ref` names by its number alone when the conversation has not read it: it did not
 * open, show or write it (`seen`, its NotesSeen), and its prompt does not give it, as it gives Family whole and the
 * note of the project it belongs to (`project`) by its number. A number copied wrong reaches another note, as one did,
 * which only the result's title told. A note named by its title or another of its names is never refused, nor one
 * note_open opens, nor a number that names no note, which the edit then refuses as such.
 */
function refuseUnseenNumber(
	data: NotesData,
	ref: string | undefined,
	seen: Readonly<Record<string, Seen>>,
	project: number | undefined,
) {
	const id = ref === undefined ? undefined : numberOf(ref);
	const note = id === undefined ? undefined : data.notes.find((candidate) => candidate.id === id);
	if (
		note === undefined ||
		note.special !== undefined ||
		note.id === projectNote(data, project)?.id ||
		seen[String(note.id)] !== undefined
	) {
		return;
	}
	throw new NoteError(
		`#${note.id} is ${quote(note.title)}, which this conversation has not opened or written: name it by its title, or open it first.`,
	);
}

/**
 * Who conversation `id`'s notes are for (`audienceOf`): its owner while it is private, the family once it is shared.
 * A conversation without its thread document is the owner's, as one from before people is.
 */
async function conversationAudience(
	read: Pick<Harness, "snapshot">,
	id: ConversationId,
	context: Context,
): Promise<Audience> {
	return audienceOf(await threadState(read, id, context));
}

const openNote = defineTool({
	name: NOTE_OPEN_TOOL,
	description:
		"Read a note in full: its Markdown text, and the revision a whole new text names. Without a note, list the archived notes, which the index leaves out.",
	parameters: obj({
		note: opt(str({ description: NOTE_REF })),
	}),
	// It changes no note: running it again returns the note as it is then.
	replay: "safe",
	execute: async (args, api, context) => {
		const audience = await conversationAudience(api, api.conversationId, context);
		const data = notesFor(await readNotes(api, context), audience);
		if (args.note === undefined || args.note.trim() === "") {
			const archived = data.notes.filter((note) => note.state === "archived");
			const text =
				archived.length === 0
					? "No archived notes."
					: ["Archived notes:", ...archived.map((note) => `- ${note.title} (#${note.id}): ${note.summary}`)].join("\n");
			return { output: [{ type: "text", text }] };
		}
		const note = noteOf(data, args.note);
		// What it read is what the next message's changes are counted from (`changeSince`).
		await api.commit((tx) => seeNote(tx, api.conversationId, note, api.now()), context);
		return {
			output: [{ type: "text", text: noteText(note) }],
			details: { note: { id: note.id, title: note.title } } satisfies NoteDetails,
		};
	},
});

/** Why show_note's `anchors` name no part of note `title`: which of them is not in it, and what to give instead. */
function missedAnchor(title: string, anchors: Anchors, miss: Miss): string {
	const given = `${miss.anchor} ${quote(anchors[miss.anchor] ?? "")}`;
	const hint = miss.near === undefined ? "Open it to see its text as it is now." : `Did you mean ${quote(miss.near)}?`;
	if (miss.anchor === "section") {
		return `${given} is not a heading of ${title}. ${hint}`;
	}
	const under = anchors.section === undefined ? "" : ` under ${quote(anchors.section)}`;
	const after = miss.anchor === "to" ? ", at or after the line from names" : "";
	return `${given} is not a whole line of ${title}${under}${after}. ${hint} from and to each name one whole line as note_open shows it; its list marker and box may be left out.`;
}

const showNote = defineTool({
	name: SHOW_NOTE_TOOL,
	description: [
		"Show the person a note, or a part of it, in your answer where you call it, for them to read or to tick its checklist there: each box they tick there is ticked in the note.",
		"Use it whenever someone will act on a list: a list copied into your text cannot be ticked. It is drawn from the note as it is whenever they look, never as a copy, so do not repeat what it shows in your text.",
		"Name the part by one of its headings, or by its first and last lines, each a whole line of the note as note_open shows it, whose list marker and box may be left out; with neither, the whole note.",
	].join(" "),
	parameters: obj({
		note: str({ description: `${NOTE_REF} ${NUMBER_SEEN}` }),
		section: opt(
			str({
				description:
					"One of its headings: the part under it, up to the next heading of its level, which grows as lines are added to it.",
			}),
		),
		from: opt(
			str({
				description:
					"The first line to show: a whole line of the note as note_open shows it, whose list marker and box may be left out. Without to, the list or paragraph it starts.",
			}),
		),
		to: opt(str({ description: "With from, the last line to show: a whole line too." })),
	}),
	// It changes no note: running it again shows the note as it is then.
	replay: "safe",
	execute: async (args, api, context) => {
		const thread = await threadState(api, api.conversationId, context);
		const data = notesFor(await readNotes(api, context), audienceOf(thread));
		const seen = (await api.snapshot(NotesSeen, api.conversationId, context))?.notes ?? {};
		refuseUnseenNumber(data, args.note, seen, thread.project);
		const note = noteOf(data, args.note);
		if (note.state === "trashed") {
			throw new NoteError(`${note.title} is in the trash: nothing of it can be shown.`);
		}
		const given = (anchor: string | undefined) => (anchor === undefined || anchor.trim() === "" ? undefined : anchor);
		const anchors: Anchors = { section: given(args.section), from: given(args.from), to: given(args.to) };
		if (anchors.to !== undefined && anchors.from === undefined) {
			throw new NoteError("Give from with to: the first line to show and the last.");
		}
		const range = locateExcerpt(note.body, anchors);
		if ("anchor" in range) {
			throw new NoteError(missedAnchor(note.title, anchors, range));
		}
		// What they tick there reaches the model with their next message, as the result says: the changes to a note the
		// conversation never read before count from here (`changeSince`), and to Family are in the prompt.
		if (note.special === undefined && seen[String(note.id)] === undefined) {
			await api.commit((tx) => seeNote(tx, api.conversationId, note, api.now()), context);
		}
		const part = anchors.section === undefined ? note.title : `${note.title} › ${anchors.section}`;
		const shown = excerptText(note.body, range);
		return {
			output: [
				{
					type: "text",
					text: [
						`Shown in your answer: ${part} (#${note.id}), as it is whenever they look; they can tick its boxes there, and what they change reaches you with their next message. It shows now:`,
						shown === "" ? "(Nothing yet.)" : shown,
					].join("\n"),
				},
			],
			details: { note: { id: note.id, title: note.title }, ...anchors } satisfies ExcerptDetails,
		};
	},
});

const searchNote = defineTool({
	name: NOTE_SEARCH_TOOL,
	description: [
		"Search the notes this conversation may see, as grep does: the lines of their text that match a pattern, with their line numbers, grouped by note.",
		"Use it before you save a fact or start a note, to find where its topic is already written, and change or link that note rather than write the fact again.",
		"The pattern is a regular expression in RE2's syntax, as ripgrep's: no look-ahead or look-behind, no backreferences. Case is ignored unless caseSensitive.",
		"A match does not open a note: open it, or name it by its title, before you edit it.",
	].join(" "),
	parameters: NOTE_SEARCH_PARAMETERS,
	// It only reads, and a match is not a note seen: running it again finds what the notes hold then.
	replay: "safe",
	execute: async (args, api, context) => {
		// The audience as it is now: a conversation shared since searches only the family's notes.
		const audience = await conversationAudience(api, api.conversationId, context);
		const data = notesFor(await readNotes(api, context), audience);
		return { output: [{ type: "text", text: searchNotes(data, args, () => api.now()) }] };
	},
});

/**
 * What `note_edit` takes: the edits the model makes, without those only a page makes (`lines`, `project`, `family`).
 */
const NOTE_EDIT_PARAMETERS = obj({
	note: str({
		description: `${NOTE_REF} ${NUMBER_SEEN} With create, the new note's title, at most ${NOTE_TITLE_MAX} characters.`,
	}),
	create: opt(bool({ description: "Create the note, with its summary." })),
	title: opt(
		str({
			description: `A new title, at most ${NOTE_TITLE_MAX} characters; the old one stays another name for it.`,
		}),
	),
	summary: opt(
		str({
			description: `Its line in the index: what it holds and when it helps, in one sentence of at most ${NOTE_SUMMARY_MAX} characters.`,
		}),
	),
	aliases: opt(arr(str(), { description: "The other names it answers to, replacing those it has." })),
	append: opt(str({ description: "Markdown added at the end of its text: a line of a list, a new section." })),
	replace: opt(
		arr(
			obj({
				old: str({ description: "Text of the note exactly as it is, found once." }),
				new: str({ description: "What replaces it; empty to delete it." }),
			}),
			{ description: "Changes to parts of its text: a line ticked, a fact corrected, a section brought up to date." },
		),
	),
	text: opt(
		str({
			description:
				"Its whole new text, replacing all it holds: to reorganize it or bring a plan up to date. Give revision with it.",
		}),
	),
	revision: opt(
		int({
			description:
				"With text: the revision you read the note at, from note_open, or from the prompt for Family. A note changed since is refused, so nothing saved meanwhile is lost.",
		}),
	),
	mergeInto: opt(
		str({
			description: "Another note that takes this one's text and names; this one is archived.",
		}),
	),
	state: opt(
		unsafe<NoteState>({
			type: "string",
			enum: [...NOTE_STATES],
			description: "active; archived once its topic is over; trashed only when someone asks to delete it.",
		}),
	),
});

/**
 * The answer a call is part of: its run, and the latest message the run answers, so a message placed while it goes on
 * starts another. Without a run (a call outside one), none, and the call makes its own version.
 */
function turnOf(live: LiveState | undefined) {
	const run = live?.run;
	return run === undefined ? {} : { turn: `${run.taskId}:${run.inputs.at(-1) ?? ""}` };
}

/**
 * What others changed, since this conversation last read them (`seen`), in the notes it just wrote, each as it `was`
 * before: its own edit is what it last saw of them now, so no message would tell it any more. Family aside, which its
 * prompt holds whole.
 */
async function changedElsewhere(
	api: ToolExecutionApi,
	was: readonly Note[],
	seen: Readonly<Record<string, Seen>>,
	context: Context,
): Promise<string[]> {
	const changes: NoteChange[] = [];
	for (const note of was) {
		const last = seen[String(note.id)];
		if (last === undefined || note.special !== undefined) {
			continue;
		}
		const change = changeSince(note, await readVersions(api, note.id, context), last, api.conversationId);
		if (change !== undefined) {
			changes.push(change);
		}
	}
	return changesText(changes, await api.snapshot(People, context));
}

const editNote = defineTool({
	name: NOTE_EDIT_TOOL,
	description: [
		"Save what is worth keeping, before you answer and without being asked: a fact about the person or their family, a line of a list, where a plan or a project stands.",
		"Change one note, or create it: its name and summary, its Markdown text, and whether it is active, archived or in the trash.",
		"All of a call applies, or none of it when one part fails, and the result says why.",
	].join(" "),
	parameters: NOTE_EDIT_PARAMETERS,
	execute: async (args, api, context) => {
		// The schema refuses other keys, the page's own fields among them; only its own fields go on all the same.
		const { note, create, title, summary, aliases, append, replace, text, revision, mergeInto, state } = args;
		const edit: NoteEdit = { note, create, title, summary, aliases, append, replace, text, revision, mergeInto, state };
		const { result, was, lastSeen } = await api.commit(async (tx) => {
			// Without the conversation once it was deleted, as when this commits just after the deletion.
			const by = await chatSource(tx, api.conversationId, {
				at: api.now(),
				...turnOf(await tx.doc(LiveDoc, api.conversationId)),
			});
			// Read in the commit, so a conversation shared meanwhile edits with the family's audience, not its owner's.
			const thread = await tx.doc(Thread, api.conversationId);
			const audience = audienceOf(thread);
			// The note it changes, and the one it merges into, which takes its text and names.
			const visible = notesFor(await tx.doc(Notes), audience);
			const seen = (await tx.doc(NotesSeen, api.conversationId)).notes;
			refuseUnseenNumber(visible, create === true ? undefined : note, seen, thread.project);
			refuseUnseenNumber(visible, mergeInto, seen, thread.project);
			const before = { notes: plain(visible.notes), seen: plain(seen) };
			const edited = await editNotes(tx, edit, by, audience);
			// The note it names, and the one that was merged into.
			const written = new Set([edited.note.id, ...edited.changed]);
			for (const note of edited.data.notes.filter(({ id }) => written.has(id))) {
				await seeNote(tx, api.conversationId, note, by.at);
			}
			return { result: edited, was: before.notes.filter(({ id }) => written.has(id)), lastSeen: before.seen };
		}, context);
		const report = [result.report, ...(await changedElsewhere(api, was, lastSeen, context))].join("\n");
		const details: NoteDetails = { note: { id: result.note.id, title: result.note.title } };
		const before = was.find(({ id }) => id === result.note.id);
		// Only a change of one note's content is undone from its chip: an archive, a trash or a merge stays.
		if (mergeInto === undefined && result.note.state === (before?.state ?? "active")) {
			details.revision = {
				...(before === undefined ? {} : { before: before.revision }),
				after: result.note.revision,
			};
		}
		return { output: [{ type: "text", text: report }], details };
	},
});

/**
 * The `people` section, who the model talks with; the `notes` section, with the notes the conversation's audience sees;
 * the `project` section of a conversation in a project; and the note tools. Every conversation selects it: notes need
 * no sandbox.
 */
export function notesExtension(): Extension {
	return defineExtension({
		name: "notes",
		sections: [
			section("people", async (input, context) => {
				const thread = await threadState(input.read, input.conversationId, context);
				return peoplePrompt(audienceOf(thread), threadOwner(thread), await input.read.snapshot(People, context));
			}),
			section("notes", async (input, context) => {
				const audience = await conversationAudience(input.read, input.conversationId, context);
				return notesPrompt(notesFor(await readNotes(input.read, context), audience), audience);
			}),
			section("project", async (input, context) => {
				const thread = await input.read.snapshot(Thread, input.conversationId, context);
				if (thread?.project === undefined) {
					return undefined;
				}
				const notes = notesFor(await readNotes(input.read, context), audienceOf(thread));
				return projectPrompt(projectNote(notes, thread.project));
			}),
		],
		tools: [openNote, searchNote, editNote, showNote],
	});
}
