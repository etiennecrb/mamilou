// note_search: it finds only the notes a conversation may see, quickly and within a bounded result, and its lines are
// those the other note tools take.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import type { Harness, JsonObject } from "@earendil-works/pi-durable";
import { Thread } from "../src/extensions/conversations/threads.ts";
import { SHOW_NOTE_TOOL } from "../src/extensions/notes/excerpt.ts";
import {
	NOTE_EDIT_TOOL,
	NOTE_OPEN_TOOL,
	NOTE_SEARCH_TOOL,
	type Note,
	type NotesData,
} from "../src/extensions/notes/note-model.ts";
import { NoteError } from "../src/extensions/notes/note-names.ts";
import { Notes, NotesSeen, readNotes } from "../src/extensions/notes/notes.ts";
import { PatternError } from "../src/shared/grep.ts";
import { noteTool, OWNER, page, toolApi, withHarness } from "./notes-fixture.ts";

/** A note to search, written straight into the notes as it is, its fields given as they are kept. */
function searchable(id: number, title: string, body: string, rest: Partial<Note> = {}): Note {
	return {
		id,
		title,
		summary: `About ${title}.`,
		aliases: [],
		body,
		revision: 1,
		conversations: [],
		state: "active",
		created: page(),
		changed: page(),
		...rest,
	};
}

const PIANO = [
	"- Teacher: Mme Durand",
	"- Lessons on Wednesday at 17:00",
	"- Exam: 28 March at 14:00",
	"",
	"## Pieces",
	"- [ ] Für Elise",
	"- [x] Gymnopédie No. 1",
].join("\n");

/** Family, Léo's piano and the garden, the family's, then the owner's own present ideas, last so no other id moves. */
function searchedNotes(withPrivate = true): NotesData {
	const notes = [
		searchable(2, "Family", "## Paul\n- Hates long-haul flights\n\n## Marie\n- Can't eat nuts", {
			special: "family",
			summary: "",
		}),
		searchable(3, "Léo's piano", PIANO, { aliases: ["Piano lessons"] }),
		searchable(4, "Garden", "- [ ] Sow the beans\n- Budget: 1+1 beds, [raised]"),
		...(withPrivate ? [searchable(5, "Gift ideas", "- A piano lamp for Léo's exam", { owner: OWNER })] : []),
	];
	return { next: 6, notes, erasures: 0 };
}

/** Put `data` in place of the notes. */
function seedNotes(harness: Harness, data: NotesData) {
	return harness.commit(async (tx) => {
		const doc = await tx.doc(Notes);
		doc.next = data.next;
		doc.notes.splice(0, doc.notes.length, ...data.notes);
	}, context);
}

/** What note_search answers conversation `conversation`, as the model reads it. */
async function searchText(harness: Harness, conversation: number, args: JsonObject): Promise<string> {
	const result = await noteTool(NOTE_SEARCH_TOOL).execute(args, toolApi(harness, conversation, 1_000), context);
	assert.equal(result.details, undefined, "a search names no note seen");
	return (result.output ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");
}

/** A private conversation of the owner's, one shared with the family, and one of Marie's own. */
async function searchConversations(harness: Harness) {
	const create = () =>
		harness.commit(async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id, context);
	const [mine, shared, maries] = [await create(), await create(), await create()];
	await harness.commit(async (tx) => {
		(await tx.doc(Thread, shared)).shared = true;
		(await tx.doc(Thread, maries)).owner = "marie@localhost";
	}, context);
	return { mine, shared, maries };
}

test("note_search finds no one's own note in a shared conversation or another person's, by its text, count or name", async () => {
	await withHarness(async (harness) => {
		const { mine, shared, maries } = await searchConversations(harness);
		const queries: JsonObject[] = [
			{ pattern: "piano" },
			{ pattern: "piano", in: ["text", "title", "summary", "aliases"] },
			{ pattern: "piano|exam|lamp", output: "notes" },
			{ pattern: "piano|exam|lamp", output: "count" },
			{ pattern: "e", limit: 1 },
			{ pattern: "e", states: ["active", "archived", "trashed"], output: "count" },
		];
		const refused = async (conversation: number, ref: string) => {
			const error = await searchText(harness, conversation, { pattern: "piano", notes: [ref] }).catch(
				(caught: unknown) => caught,
			);
			assert.ok(error instanceof NoteError);
			return error.message;
		};
		const answers = async () => {
			const said: string[] = [];
			for (const conversation of [shared, maries]) {
				for (const query of queries) {
					said.push(await searchText(harness, conversation, query));
				}
				said.push(await refused(conversation, "Gift ideas"), await refused(conversation, "#5"));
			}
			return said;
		};

		await seedNotes(harness, searchedNotes(true));
		const withIt = await answers();
		assert.match(await searchText(harness, mine, { pattern: "lamp" }), /# Gift ideas \(#5\)\n1: - A piano lamp/);
		await seedNotes(harness, searchedNotes(false));
		const without = await answers();

		assert.deepEqual(withIt, without, "the same answers, counts and refusals, as if the note were not there");
		for (const said of withIt) {
			assert.doesNotMatch(said, /Gift ideas \(|lamp/);
		}
		assert.equal(withIt[0], 'No note matches "piano".', "a lamp for a piano exam is someone's own present");
		assert.match(
			withIt[1] ?? "",
			/^3 matching line\(s\) in 1 note\(s\)\.[^\n]*\n# Léo's piano \(#3\)\ntitle: Léo's piano\n/,
		);
		assert.equal(withIt[6], 'There is no note "Gift ideas". The notes: Family (#2), Léo\'s piano (#3), Garden (#4).');
		assert.equal(withIt[7], 'There is no note "#5". The notes: Family (#2), Léo\'s piano (#3), Garden (#4).');
	});
});

test("note_search numbers lines as the note's text counts them, with context, and lists or counts notes like grep", async () => {
	await withHarness(async (harness) => {
		const { mine } = await searchConversations(harness);
		await seedNotes(harness, searchedNotes());
		const search = (args: JsonObject) => searchText(harness, mine, args);
		const lines = PIANO.split("\n");

		const exam = await search({ pattern: "exam" });
		assert.match(exam, /^2 matching line\(s\) in 2 note\(s\)\. Line numbers count the lines of a note's text from 1/);
		assert.match(exam, /# Léo's piano \(#3\)\n3: - Exam: 28 March at 14:00\n# Gift ideas \(#5\)\n1: - A piano lamp/);
		assert.equal(lines[2], "- Exam: 28 March at 14:00", "line 3 of its text");

		assert.match(await search({ pattern: "exam", notes: ["Piano lessons"], before: 1 }), /\n2- [^\n]*17:00\n3: - Exam/);
		assert.match(await search({ pattern: "exam", notes: ["#3"], after: 2 }), /\n3: - Exam[^\n]*\n4- \n5- ## Pieces$/);
		const around = await search({ pattern: "Teacher|Für", notes: ["Léo's piano"], context: 1 });
		assert.match(
			around,
			/\n1: - Teacher: Mme Durand\n2- - Lessons[^\n]*\n--\n5- ## Pieces\n6: - \[ \] Für Elise\n7- - \[x\]/,
		);
		const apart = await search({ pattern: "Teacher|Für", notes: ["Léo's piano"] });
		assert.match(apart, /\n1: - Teacher: Mme Durand\n6: - \[ \] Für Elise$/, "no separator without context, as grep");

		assert.equal(
			await search({ pattern: "piano|exam", output: "notes" }),
			"2 matching line(s) in 2 note(s).\n- Léo's piano (#3)\n- Gift ideas (#5)",
		);
		assert.equal(
			await search({ pattern: "e", output: "count" }),
			"12 matching line(s) in 4 note(s).\n- Family (#2): 3\n- Léo's piano (#3): 6\n- Garden (#4): 2\n- Gift ideas (#5): 1",
		);
		const limited = await search({ pattern: "e", limit: 4 });
		assert.match(
			limited,
			/# Family \(#2\)\n2: [^\n]*\n4: [^\n]*\n5: [^\n]*\n# Léo's piano \(#3\)\n1: - Teacher: Mme Durand\n\(Left out more matching line\(s\): 8 past the limit of 4\. Narrow the search\.\)$/,
		);
		assert.equal(await search({ pattern: "violin" }), 'No note matches "violin".');
	});
});

test("a line note_search returns is one show_note starts from and note_edit replaces", async () => {
	await withHarness(async (harness) => {
		const { mine } = await searchConversations(harness);
		await seedNotes(harness, searchedNotes());
		const found = await searchText(harness, mine, { pattern: "^- exam", notes: ["Léo's piano"] });
		const line = /\n3: (.*)$/.exec(found)?.[1];
		assert.equal(line, "- Exam: 28 March at 14:00");
		const api = toolApi(harness, mine, 2_000);
		const shown = await noteTool(SHOW_NOTE_TOOL).execute({ note: "Léo's piano", from: line }, api, context);
		assert.deepEqual(shown.details, {
			note: { id: 3, title: "Léo's piano" },
			from: line,
			section: undefined,
			to: undefined,
		});
		await noteTool(NOTE_EDIT_TOOL).execute(
			{ note: "Léo's piano", replace: [{ old: line, new: "- Exam: 4 April at 14:00" }] },
			api,
			context,
		);
		assert.match(
			(await readNotes(harness, context)).notes.find((note) => note.id === 3)?.body ?? "",
			/- Exam: 4 April/,
		);
	});
});

test("note_search looks in titles, summaries and other names when asked, and in archived notes or the trash, marked", async () => {
	await withHarness(async (harness) => {
		const { mine } = await searchConversations(harness);
		const data = searchedNotes();
		data.notes.push(
			searchable(6, "Old piano", "- Sold the piano in 2025", { state: "archived" }),
			searchable(7, "Piano movers", "- The movers broke a piano leg", { state: "trashed", trashed: 1_000 }),
		);
		await seedNotes(harness, data);
		const search = (args: JsonObject) => searchText(harness, mine, args);

		assert.equal(
			await search({ pattern: "piano", in: ["title", "summary", "aliases"], notes: ["#3"] }),
			"3 matching line(s) in 1 note(s). Line numbers count the lines of a note's text from 1, as note_open shows it under its heading. A line comes back whole, as it is written: give it as show_note's from, or as note_edit's replace old when it occurs once in the note.\n# Léo's piano (#3)\ntitle: Léo's piano\nsummary: About Léo's piano.\nalso called: Piano lessons",
		);
		assert.doesNotMatch(await search({ pattern: "piano" }), /Old piano|movers/, "active notes alone unless asked");
		const everywhere = await search({ pattern: "piano", states: ["active", "archived", "trashed"] });
		assert.match(everywhere, /\n# Old piano \(#6, archived\)\n1: - Sold the piano in 2025\n/);
		assert.match(everywhere, /\n# Piano movers \(#7, in the trash\)\n1: - The movers broke a piano leg$/);
		assert.doesNotMatch(await search({ pattern: "piano", states: ["archived"] }), /Léo|movers/);
		assert.match(await search({ pattern: "leg", notes: ["Piano movers"] }), /# Piano movers \(#7, in the trash\)/);
		assert.equal(
			await search({ pattern: "leg", notes: ["Piano movers"], states: ["active"] }),
			'No note matches "leg".',
		);
	});
});

test("note_search takes fixed text as it is, and ignores case unless asked not to", async () => {
	await withHarness(async (harness) => {
		const { mine } = await searchConversations(harness);
		await seedNotes(harness, searchedNotes());
		const search = (args: JsonObject) => searchText(harness, mine, args);
		assert.match(await search({ pattern: "1+1 beds, [raised]", fixed: true }), /\n2: - Budget: 1\+1 beds, \[raised\]$/);
		assert.equal(await search({ pattern: "11", fixed: true }), 'No note matches "11".');
		assert.equal(await search({ pattern: "a.c\\E(", fixed: true }), 'No note matches "a.c\\E(".');
		assert.match(await search({ pattern: "[raised]" }), /^13 matching line/, "a class of letters, not fixed");
		assert.match(await search({ pattern: "LÉO'S PIANO", in: ["title"] }), /title: Léo's piano/);
		assert.match(await search({ pattern: "durand" }), /1: - Teacher: Mme Durand/);
		assert.equal(await search({ pattern: "durand", caseSensitive: true }), 'No note matches "durand".');
		assert.match(await search({ pattern: "Durand", caseSensitive: true }), /1: - Teacher: Mme Durand/);
	});
});

test("note_search refuses a pattern it cannot run at once, saying why, and a catastrophic one finishes quickly", async () => {
	await withHarness(async (harness) => {
		const { mine } = await searchConversations(harness);
		const notes = Array.from({ length: 60 }, (_, index) =>
			searchable(index + 3, `Note ${index}`, `${"a".repeat(19_999)}!`),
		);
		await seedNotes(harness, { next: 63, notes, erasures: 0 });
		const refusal = async (pattern: string) => {
			const started = performance.now();
			const error = await searchText(harness, mine, { pattern }).catch((caught: unknown) => caught);
			assert.ok(performance.now() - started < 1_000, `${pattern} is refused before any note is searched`);
			assert.ok(error instanceof PatternError);
			return error.message;
		};
		assert.match(await refusal("(a)\\1"), /backreferences, such as "\\1", are not supported\. The syntax is RE2's/);
		assert.match(await refusal("(?P<x>a)(?P=x)"), /backreferences/);
		assert.match(
			await refusal("piano(?= exam)"),
			/look-ahead and look-behind, such as \(\?= or \(\?<!, are not supported/,
		);
		assert.match(await refusal("(?<!grand )piano"), /look-ahead and look-behind/);
		assert.match(
			await refusal("(a{1,50}){1,50}$"),
			/the repeat count "\{1,50\}" is invalid or too large: a count is 1000 at most/,
		);
		assert.match(await refusal("(piano"), /missing closing \): "\(piano"/);
		assert.match(
			await refusal(`${"[ab]{1000}".repeat(10)}c`),
			/is too complex to search: its repeats make 10003 steps, over 600\. Use \+ or \* rather than large counts\.$/,
		);
		assert.match(await refusal("(a{1,30}){1,30}$"), /too complex to search: its repeats make \d+ steps/);
		assert.equal(await refusal("a".repeat(501)), "A pattern is 500 characters at most: yours has 501.");
		assert.equal(await refusal(""), "Give a pattern: the text, or the regular expression, to find.");

		for (const pattern of ["(a+)+$", "(a|aa)+$", "(a{1,10}){1,10}$"]) {
			const started = performance.now();
			assert.equal(await searchText(harness, mine, { pattern }), `No note matches "${pattern}".`);
			const took = performance.now() - started;
			assert.ok(took < 1_000, `${pattern} over 60 notes of 20,000 characters took ${Math.round(took)} ms`);
		}
	});
});

test("note_search stops with a reason once it has run a second, on the Harness's clock", async () => {
	await withHarness(async (harness) => {
		const { mine } = await searchConversations(harness);
		const lines = Array.from({ length: 1_500 }, (_, index) => `- Line ${index}`).join("\n");
		await seedNotes(harness, { next: 4, notes: [searchable(3, "Long", lines)], erasures: 0 });
		// A clock that moves a millisecond each time it is read, as a slow search's would, whatever the machine.
		let clock = 0;
		const api = toolApi(harness, mine, () => {
			clock += 1;
			return clock;
		});
		await assert.rejects(
			noteTool(NOTE_SEARCH_TOOL).execute({ pattern: "line" }, api, context),
			(error) =>
				error instanceof NoteError &&
				error.message ===
					"The search took over 1000 ms and stopped: give a simpler pattern, or name the notes to search.",
		);
		assert.ok(clock > 1_000 && clock < 1_100, `it stopped as soon as the clock passed: ${clock}`);
		assert.match(await searchText(harness, mine, { pattern: "line" }), /^1500 matching line\(s\)/, "on a still clock");
	});
});

test("note_search's result stays within 10,000 characters, and a long line is cut around its match and marked", async () => {
	await withHarness(async (harness) => {
		const { mine } = await searchConversations(harness);
		const lines = Array.from({ length: 100 }, (_, index) => `- Line ${index}: ${"words ".repeat(15)}`).join("\n");
		const long = `${"x".repeat(1_500)} the piano tuner comes on 3 May ${"y".repeat(1_500)}`;
		const notes = [
			...Array.from({ length: 20 }, (_, index) => searchable(index + 3, `Note ${index}`, lines)),
			searchable(30, "Tuning", `- Short line\n${long}`),
		];
		await seedNotes(harness, { next: 31, notes, erasures: 0 });
		for (const output of ["lines", "notes", "count"]) {
			const all = await searchText(harness, mine, { pattern: ".", output, limit: 200 });
			assert.ok(all.length <= 10_000, `${output}: ${all.length} characters`);
		}
		const all = await searchText(harness, mine, { pattern: ".", limit: 200 });
		assert.match(all, /^2002 matching line\(s\) in 21 note\(s\)\./);
		const [, cut] =
			/\(Left out more matching line\(s\): 1802 past the limit of 200, and (\d+) past 10000 characters\. Narrow the search\.\)$/.exec(
				all,
			) ?? [];
		const shown = all.split("\n").filter((line) => /^\d+: /.test(line)).length;
		assert.equal(Number(cut), 200 - shown, "every match the cap left out is counted");

		const tuning = await searchText(harness, mine, { pattern: "piano tuner" });
		assert.match(tuning, / A line that ends in \[line cut\] is only part of it: open the note to quote it\.\n/);
		const line = /\n2: (.*)$/.exec(tuning)?.[1] ?? "";
		assert.match(line, /^…x+ the piano tuner comes on 3 May y+… \[line cut\]$/);
		assert.equal(line.length, 300 + 2 + " [line cut]".length);

		// A window's edge is not the line's end: "ab$" matches only the last "ab", not one at a window's edge.
		const edge = `${"x".repeat(998)}ab${"y".repeat(1_500)}ab`;
		await seedNotes(harness, { next: 4, notes: [searchable(3, "Edge", edge)], erasures: 0 });
		const ending = /\n1: (.*)$/.exec(await searchText(harness, mine, { pattern: "ab$" }))?.[1] ?? "";
		assert.match(ending, /^…y+ab \[line cut\]$/);
		const start = `${"x".repeat(1_000)}ab${"y".repeat(1_500)} ab`;
		await seedNotes(harness, { next: 4, notes: [searchable(3, "Edge", start)], erasures: 0 });
		const word = /\n1: (.*)$/.exec(await searchText(harness, mine, { pattern: "\\bab" }))?.[1] ?? "";
		assert.match(word, /^…y+ ab \[line cut\]$/, "nor is a window's start a word's");
	});
});

test("a note found by note_search is not one this conversation opened: its number alone edits it only once opened", async () => {
	await withHarness(async (harness) => {
		const { mine } = await searchConversations(harness);
		await seedNotes(harness, searchedNotes());
		const api = toolApi(harness, mine, 2_000);
		assert.match(await searchText(harness, mine, { pattern: "exam" }), /# Léo's piano \(#3\)/);
		assert.equal(await harness.snapshot(NotesSeen, mine, context), undefined, "nothing recorded as seen");
		await assert.rejects(
			noteTool(NOTE_EDIT_TOOL).execute({ note: "#3", append: "- [ ] Book the hall" }, api, context),
			/#3 is "Léo's piano", which this conversation has not opened or written: name it by its title, or open it first\./,
		);
		await noteTool(NOTE_OPEN_TOOL).execute({ note: "#3" }, api, context);
		await noteTool(NOTE_EDIT_TOOL).execute({ note: "#3", append: "- [ ] Book the hall" }, api, context);
	});
});

test("note_search takes only its own arguments, within their bounds", () => {
	const call = (args: JsonObject) =>
		validateToolArguments(noteTool(NOTE_SEARCH_TOOL), {
			type: "toolCall",
			id: "call-1",
			name: NOTE_SEARCH_TOOL,
			arguments: args,
		});
	const full = {
		pattern: "piano",
		fixed: true,
		caseSensitive: true,
		in: ["text", "title", "summary", "aliases"],
		notes: ["#3"],
		states: ["active", "archived", "trashed"],
		before: 1,
		after: 2,
		context: 3,
		output: "count",
		limit: 200,
	};
	assert.deepEqual(call(full), full);
	assert.throws(() => call({ pattern: "piano", limit: 201 }), /limit/);
	assert.throws(() => call({ pattern: "piano", in: ["body"] }), /in\.0/);
	assert.throws(() => call({ pattern: "piano", output: "json" }), /output/);
	assert.throws(() => call({ pattern: "piano", regex: true }), /- regex: unknown field/);
	assert.throws(() => call({}), /pattern/);
});
