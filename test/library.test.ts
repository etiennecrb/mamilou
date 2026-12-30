// Libraries: files are added once, numbered or versioned, Mamilou's descriptions land only on the file they were
// written for and can be put back, one that failed is said to be on its way no more, the prompt's index changes only
// with the family's library, a conversation reads a family file only once it is granted and its project's without
// asking, and a project collects its conversations' files.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createRegistry, Harness, type ToolExecutionApi } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { buildModels } from "../src/agent/build-models.ts";
import { chatSource } from "../src/agent/forget.ts";
import { collectIntoProject, dropOtherProjects, libraryNeeds } from "../src/agent/library-needs.ts";
import { cardOf, isStep } from "../src/agent/messages.ts";
import { notesNeeds } from "../src/agent/notes-needs.ts";
import { FAUX_MODELS } from "../src/config.ts";
import type { allowed } from "../src/extensions/approvals/gate.ts";
import { Files, type StoredFile, workspacePath } from "../src/extensions/conversations/files.ts";
import { Thread } from "../src/extensions/conversations/threads.ts";
import { describeFile, describer, excerptFile, FILE_DESCRIPTION_PROMPT } from "../src/extensions/library/describing.ts";
import {
	addToLibrary,
	applyDescription,
	emptyLibrary,
	grantedOf,
	LIBRARY_OPEN_TOOL,
	LIBRARY_REQUEST_TOOL,
	Library,
	type LibraryData,
	libraryPrompt,
	libraryShas,
	readLibrary,
	removeFromLibrary,
	requestedFiles,
	restoreLibraryVersion,
	setDescription,
	writeLibrary,
} from "../src/extensions/library/library.ts";
import { libraryApprovals, libraryExtension } from "../src/extensions/library/library-tools.ts";
import type { Source } from "../src/extensions/notes/note-model.ts";
import { notesExtension } from "../src/extensions/notes/note-tools.ts";
import { editNotes } from "../src/extensions/notes/notes.ts";
import { tidySummary } from "../src/extensions/notes/project-summary.ts";
import { Composer } from "../src/ui/composer.tsx";
import { DocumentsView } from "../src/ui/documents.tsx";
import { MessageFiles } from "../src/ui/files.tsx";
import {
	DescriptionForm,
	GrantCard,
	grantLine,
	LibraryHistory,
	LibrarySection,
	libraryPaths,
} from "../src/ui/library.tsx";
import { PanelBody } from "../src/ui/panel-overview.tsx";
import { asking } from "./asking-fixture.ts";
import { until } from "./until.ts";

const page = (at = 1_000): Source => ({ by: "page", at });
const sha = (digit: string) => digit.repeat(64);

const notOpen = () => assert.fail("nothing here reaches the rest of the app");
/** What the app gives the library, on what is stored alone. */
const needs = libraryNeeds({
	later: { uploads: notOpen, connectors: notOpen, reading: () => undefined, charge: notOpen },
});
const lease = { sha: sha("a"), name: "lease.pdf", size: 1200, type: "application/pdf" };

test("a file is added once, a name taken is numbered or versioned, and every version is kept for the sweep", () => {
	let data = addToLibrary(emptyLibrary(), lease, page(), "separate", "en").data;
	const again = addToLibrary(data, lease, page(2_000), "separate");
	assert.equal(again.changed, false, "the same bytes under the same name are the file already listed");
	data = addToLibrary(data, { ...lease, sha: sha("b") }, page(3_000), "separate").data;
	assert.deepEqual(
		data.files.map((file) => file.name),
		["lease.pdf", "lease (2).pdf"],
	);
	// A version the assistant handed over, with no language: described in the one the file was added in.
	const versioned = addToLibrary(data, { ...lease, sha: sha("c") }, page(4_000), "version");
	assert.equal(versioned.data.files.length, 2);
	const file = versioned.data.files[0];
	assert.equal(file?.current.sha, sha("c"));
	assert.deepEqual(
		file?.versions.map((version) => version.sha),
		[sha("a")],
	);
	assert.deepEqual(file?.describing, { language: "en" }, "a new version Mamilou describes again, in its language");
	assert.deepEqual(new Set(libraryShas(versioned.data)), new Set([sha("a"), sha("b"), sha("c")]));
	const earlier = versioned.data.files[0]?.versions[0]?.at ?? -1;
	assert.throws(() => restoreLibraryVersion(versioned.data, 1, earlier + 1, page(5_000)), /no such version/);
	const restored = restoreLibraryVersion(versioned.data, 1, earlier, page(5_000));
	assert.equal(restored.files[0]?.current.sha, sha("a"), "a version is named by when it was stored, not its place");
	assert.equal(removeFromLibrary(restored, 1).files.length, 1);
});

test("each version has a time of its own, even several stored at once, as a conversation moved into a project brings", () => {
	let data = addToLibrary(emptyLibrary(), lease, page(), "separate").data;
	for (const digit of ["b", "c", "d"]) {
		data = addToLibrary(data, { ...lease, sha: sha(digit) }, page(2_000), "version").data;
	}
	const versions = data.files[0]?.versions ?? [];
	assert.equal(new Set([data.files[0]?.current, ...versions].map((version) => version?.at)).size, 4);
	for (const version of versions) {
		const restored = restoreLibraryVersion(data, 1, version.at, page(2_000));
		assert.equal(restored.files[0]?.current.sha, version.sha, "the version named is the one put back");
		assert.ok((restored.files[0]?.current.at ?? 0) > (restored.files[0]?.versions.at(-1)?.at ?? 0));
	}
	assert.equal(versions[1]?.by.at, 2_000, "who added it and when stays as it was");
});

test("Mamilou's description lands only on the file it was written for, and tidies the person's once", () => {
	let data: LibraryData = addToLibrary(emptyLibrary(), lease, page(), "separate", "fr").data;
	const basis = { id: 1, sha: sha("a"), description: "" };
	data = applyDescription(data, basis, "  « Bail de l’appartement, signé en 2024. »  ") ?? data;
	assert.equal(data.files[0]?.description, "« Bail de l’appartement, signé en 2024. »");
	assert.equal(data.files[0]?.describedBy, "assistant");
	assert.equal(data.files[0]?.describing, undefined);

	data = setDescription(data, 1, "bail appart", "fr");
	assert.equal(data.files[0]?.describedBy, "you");
	assert.deepEqual(data.files[0]?.describing, { language: "fr" }, "Mamilou tidies what the person wrote");
	const stale = applyDescription(data, basis, "Written for what the file said before.");
	assert.equal(stale, undefined, "a description written from an earlier text is dropped");
	data = applyDescription(data, { id: 1, sha: sha("a"), description: "bail appart" }, "Bail de l’appartement.") ?? data;
	assert.equal(data.files[0]?.description, "Bail de l’appartement.");
	assert.equal(data.files[0]?.describedBy, "assistant");
	assert.equal(data.files[0]?.yours, "bail appart", "theirs stays beside it, which says it was tidied");
	const versioned = addToLibrary(data, { ...lease, sha: sha("b") }, page(2_000), "version").data;
	assert.equal(versioned.files[0]?.describing, undefined, "a new version does not lose what they wrote");
	const restored = restoreLibraryVersion(versioned, 1, 1_000, page(3_000));
	assert.equal(restored.files[0]?.describing, undefined, "nor does an earlier one put back");

	const long = setDescription(data, 1, `${"x".repeat(300)}​`, "en");
	assert.ok((long.files[0]?.description.length ?? 0) <= 200, "a description is one index line");
});

test("the index lists the family's files and the project's, and is absent with neither", () => {
	assert.equal(libraryPrompt({ family: { note: 2, data: emptyLibrary() } }), undefined);
	const data = addToLibrary(emptyLibrary(), lease, page(), "separate").data;
	data.files[0] = { ...(data.files[0] as LibraryData["files"][number]), description: "The flat's lease." };
	const prompt = libraryPrompt({ family: { note: 2, data } }) ?? "";
	assert.match(prompt, /- library\/lease\.pdf \(application\/pdf, 1\.2 kB\): The flat's lease\./);
	assert.match(prompt, /library_request/);
	assert.doesNotMatch(prompt, /project\//);
	const quote = addToLibrary(emptyLibrary(), { ...lease, sha: sha("d"), name: "quote.pdf" }, page(), "separate").data;
	const project = libraryPrompt({ project: { note: 5, title: "Kitchen", data: quote } }) ?? "";
	assert.match(project, /## The project Kitchen's files\n.*without asking.*\n- project\/quote\.pdf/);
	assert.match(project, /The family's library is empty/);
});

test("a request to read the library is a card, never a step, and asks only for the family's files", () => {
	const call = { type: "toolCall" as const, id: "call-1", name: LIBRARY_REQUEST_TOOL, arguments: {} };
	assert.equal(cardOf(call, { failed: new Set(), held: new Set() })?.kind, "grant");
	assert.ok(!isStep(call, { failed: new Set(), held: new Set() }));
	assert.ok(
		isStep(call, { failed: new Set(["call-1"]), held: new Set() }),
		"a failed request shows as a step, so the failure shows",
	);
	const family = { note: 2, data: addToLibrary(emptyLibrary(), lease, page(), "separate").data };
	const project = {
		note: 5,
		title: "Kitchen",
		data: addToLibrary(emptyLibrary(), { ...lease, sha: sha("d"), name: "quote.pdf" }, page(), "separate").data,
	};
	const files = requestedFiles(
		{ family, project },
		{ paths: ["library/lease.pdf", "lease.pdf", "project/quote.pdf", "library/missing.pdf"] },
	);
	assert.deepEqual(
		files.map((file) => file.path),
		["library/lease.pdf"],
	);
});

/** A Harness on memory, with the notes and library extensions, closed after `run`. */
async function withHarness(run: (harness: Harness) => Promise<void>) {
	const registry = createRegistry();
	registry.install(notesExtension(notesNeeds));
	registry.install(libraryExtension(needs));
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels(FAUX_MODELS).models, registry },
		context,
	);
	try {
		await run(harness);
	} finally {
		await harness.close(context);
	}
}

/** What a library tool sees of the Harness, as conversation `conversationId` calls it with call `callId`. */
function toolApi(harness: Harness, conversationId: number, callId = "call-1") {
	return {
		conversationId,
		callId,
		now: () => 1_000,
		snapshot: (...args: never[]) => (harness.snapshot as (...args: never[]) => unknown)(...args),
		commit: (change: never, ctx: never) => harness.commit(change, ctx),
	} as unknown as ToolExecutionApi;
}

/** A tool of the library, for a call that `yes` allows. */
const tool = (name: string, yes?: Awaited<ReturnType<typeof allowed>>) => {
	const found = libraryExtension({ ...needs, allowed: async () => yes }).tools?.find(
		(candidate) => candidate.name === name,
	);
	assert.ok(found);
	return found;
};

const text = (result: { output?: unknown }) => JSON.stringify(result.output);

test("a file under a name the library has, sent decomposed, is a new version of the one stored composed", () => {
	const stored = addToLibrary(emptyLibrary(), { ...lease, name: "re\u0301sume\u0301.pdf" }, page(), "separate").data;
	const again = addToLibrary(stored, { ...lease, sha: sha("e"), name: "résumé.pdf" }, page(2_000), "version");
	assert.equal(again.data.files.length, 1, "the same file, not a second one");
	assert.equal(again.file.versions.length, 1);
});

test("a conversation that leaves a project loses its files, out of its list and its workspace, and keeps the family's", async () => {
	await withHarness(async (harness) => {
		const chat = await harness.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		const file = (name: string, note: number, dir: "library" | "project"): StoredFile => ({
			sha: sha(String(note)),
			name,
			size: 10,
			type: "application/pdf",
			origin: "library",
			library: { note, file: 1, dir },
		});
		await harness.commit(async (tx) => {
			(await tx.doc(Files, chat)).files = [
				file("lease.pdf", 2, "library"),
				file("quote.pdf", 5, "project"),
				file("plan.pdf", 6, "project"),
			];
		}, context);
		const listed = async () => ((await harness.snapshot(Files, chat, context))?.files ?? []).map(workspacePath);

		await harness.commit((tx) => dropOtherProjects(tx, chat, 6), context);
		assert.deepEqual(await listed(), ["library/lease.pdf", "project/plan.pdf"], "moved into project 6");
		const removed = (await harness.snapshot(Files, chat, context))?.removed ?? [];
		assert.deepEqual(
			removed.map((gone) => gone.path),
			["project/quote.pdf"],
			"project 5's file leaves the workspace before the next command",
		);

		await harness.commit((tx) => dropOtherProjects(tx, chat, undefined), context);
		assert.deepEqual(await listed(), ["library/lease.pdf"], "out of every project, the family's file stays");
	});
});

test("a family file opens only once granted, its project's without asking, and a request is asked first", async () => {
	await withHarness(async (harness) => {
		const [chat, other] = await harness.commit(
			async (tx) => [
				(await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
				(await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			],
			context,
		);
		await harness.commit(
			(tx) => writeLibrary(tx, 2, (data) => addToLibrary(data, lease, page(), "separate").data),
			context,
		);
		const kitchen = await harness.commit(
			(tx) =>
				editNotes(
					tx,
					{ note: "Kitchen", create: true, summary: "The new kitchen.", project: true },
					page(),
					{
						person: "me@localhost",
					},
					notesNeeds.hasPage,
				),
			context,
		);
		const quote = { sha: sha("d"), name: "quote.pdf", size: 900, type: "application/pdf" };
		await harness.commit(async (tx) => {
			(await tx.doc(Thread, chat)).project = kitchen.note.id;
			await writeLibrary(tx, kitchen.note.id, (data) => addToLibrary(data, quote, page(), "separate").data);
		}, context);

		const open = tool(LIBRARY_OPEN_TOOL);
		const listing = text(await open.execute({}, toolApi(harness, chat), context));
		assert.match(listing, /library\/lease\.pdf.*ask with library_request/);
		assert.match(listing, /project\/quote\.pdf/);

		const refused = await open.execute({ paths: ["library/lease.pdf"] }, toolApi(harness, chat), context);
		assert.match(text(refused), /Not allowed in this conversation yet: library\/lease\.pdf/);
		const opened = await open.execute({ paths: ["project/quote.pdf"] }, toolApi(harness, chat), context);
		assert.match(text(opened), /Opened project\/quote\.pdf: [^.]*\. Read it there\."/, "and nothing is said missing");
		const files = (await harness.snapshot(Files, chat, context))?.files ?? [];
		assert.deepEqual(files.map(workspacePath), ["project/quote.pdf"]);

		const { [LIBRARY_REQUEST_TOOL]: rule } = libraryApprovals(needs, () => harness);
		assert.ok(rule);
		const ask = (...paths: string[]) => rule.prepare({ paths }, { conversation: chat }, context);
		const asked = await ask("library/lease.pdf", "library/nothing.pdf");
		assert.deepEqual("shown" in asked && asked.shown, { paths: ["library/lease.pdf"] });
		await assert.rejects(ask("library/nothing.pdf"), /has no library\/nothing\.pdf/, "nobody is asked for nothing");
		const alone = await tool(LIBRARY_REQUEST_TOOL).execute(
			{ paths: ["library/lease.pdf"] },
			toolApi(harness, chat),
			context,
		);
		assert.equal(alone.isError, true, "a call nobody allowed gives nothing");
		assert.equal((await harness.snapshot(Files, chat, context))?.files.length, 1);

		// The person says yes to what the card showed.
		const chosen = "runs" in asked ? rule.choose(asked.runs ?? null, ["library/lease.pdf"]) : undefined;
		assert.ok(chosen);
		const yes = { by: "me@localhost", runs: chosen.runs };
		await tool(LIBRARY_REQUEST_TOOL, yes).execute({}, toolApi(harness, chat), context);
		const now = await open.execute({ paths: ["library/lease.pdf"] }, toolApi(harness, chat), context);
		assert.match(text(now), /Opened library\/lease\.pdf/);
		const already = await ask("library/lease.pdf");
		assert.ok("said" in already && !already.failed, "a file already allowed needs no card");

		// Another conversation sees neither the grant nor the project.
		const elsewhere = text(await open.execute({}, toolApi(harness, other), context));
		assert.match(elsewhere, /ask with library_request/);
		assert.doesNotMatch(elsewhere, /quote\.pdf/);
	});
});

test("a request gives the files left ticked of those shown, and says which it did not give and why", async () => {
	await withHarness(async (harness) => {
		const { id } = await harness.commit(
			async (tx) => await tx.createConversation({ ownership: { kind: "ownerless" } }),
			context,
		);
		const named = (name: string, character: string) => ({ ...lease, sha: sha(character), name });
		const add = (file: typeof lease) =>
			harness.commit((tx) => writeLibrary(tx, 2, (data) => addToLibrary(data, file, page(), "separate").data), context);
		await add(lease);
		await add(named("quote.pdf", "b"));
		await add(named("will.pdf", "c"));
		const { [LIBRARY_REQUEST_TOOL]: rule } = libraryApprovals(needs, () => harness);
		assert.ok(rule);
		const asked = await rule.prepare(
			{ paths: ["library/lease.pdf", "library/quote.pdf", "library/will.pdf"] },
			{ conversation: id },
			context,
		);
		assert.ok("runs" in asked);
		assert.equal(rule.choose(asked.runs ?? null, []), undefined, "none is a no");
		assert.equal(
			rule.choose(asked.runs ?? null, ["library/passport.pdf"]),
			undefined,
			"nor does one the card did not show",
		);
		const chosen = rule.choose(asked.runs ?? null, ["library/lease.pdf", "library/quote.pdf", "library/passport.pdf"]);
		assert.deepEqual(chosen?.choice, ["library/lease.pdf", "library/quote.pdf"]);
		// The lease leaves the library while the card is open, and another file takes its name.
		await harness.commit((tx) => writeLibrary(tx, 2, (data) => removeFromLibrary(data, 1)), context);
		await add(named("lease.pdf", "d"));

		const yes = { by: "me@localhost", runs: chosen?.runs ?? null };
		const result = await tool(LIBRARY_REQUEST_TOOL, yes).execute({}, toolApi(harness, id), context);
		assert.ok("output" in result);
		const listed = (await harness.snapshot(Files, id, context))?.files ?? [];
		assert.deepEqual(listed.map(workspacePath), ["library/quote.pdf"]);
		const [said] = result.output ?? [];
		assert.equal(
			said?.type === "text" && said.text,
			[
				"The person allows library/quote.pdf in this conversation: it is in library/ in your directory before your next command.",
				"They do not allow library/will.pdf: go on without it.",
				"The library no longer has library/lease.pdf: go on without it.",
			].join("\n"),
		);
		const outcome = grantedOf({ ...asked.shown, ...(result.details as object) }, chosen?.choice);
		assert.ok(outcome);
		assert.equal(
			grantLine(outcome, new Map(), "en"),
			"Allowed: library/quote.pdf\nNot allowed: library/will.pdf\nNo longer in the documents: library/lease.pdf",
		);
	});
});

test("a request waits for the person, whose yes brings the files they left ticked into the conversation", async () => {
	const rules = libraryApprovals(needs, () => app.harness);
	const app = await asking([notesExtension(notesNeeds), libraryExtension(needs)], rules);
	await app.harness.commit(
		(tx) => writeLibrary(tx, 2, (data) => addToLibrary(data, lease, page(), "separate").data),
		context,
	);
	const paths = ["library/lease.pdf"];
	const listed = async () =>
		((await app.harness.snapshot(Files, app.root.id, context))?.files ?? []).map(workspacePath);
	assert.deepEqual(await app.card(LIBRARY_REQUEST_TOOL, { paths }), { paths });
	assert.deepEqual(await listed(), []);
	assert.equal(await app.decide(LIBRARY_REQUEST_TOOL, "once", paths), "sent");
	const { text: said, isError, details } = await app.result();
	assert.ok(!isError);
	assert.match(said, /^The person allows library\/lease\.pdf in this conversation/);
	assert.deepEqual(details, { paths, asked: { answer: "once", by: "ann@family" } });
	assert.deepEqual(await listed(), paths);
	// Asked for again, it is there already: nobody is asked.
	const again = await app.call(LIBRARY_REQUEST_TOOL, { paths });
	assert.ok(!again.result.isError);
	assert.match(JSON.stringify(again.result.content), /may read library\/lease\.pdf already/);
	await app.close();
});

test("a project's file asked for as the conversation leaves the project does not open", async () => {
	await withHarness(async (harness) => {
		const chat = await harness.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		const kitchen = await harness.commit(
			(tx) =>
				editNotes(
					tx,
					{ note: "Kitchen", create: true, summary: "The new kitchen.", project: true },
					page(),
					{
						person: "me@localhost",
					},
					notesNeeds.hasPage,
				),
			context,
		);
		await harness.commit(async (tx) => {
			(await tx.doc(Thread, chat)).project = kitchen.note.id;
			await writeLibrary(tx, kitchen.note.id, (data) => addToLibrary(data, lease, page(), "separate").data);
		}, context);
		// The person shares the conversation, which takes it out of the project, once the tool read what it may open.
		const api = toolApi(harness, chat);
		const racing = {
			...api,
			commit: async (...args: Parameters<typeof api.commit>) => {
				await harness.commit(async (tx) => {
					const thread = await tx.doc(Thread, chat);
					thread.shared = true;
					delete thread.project;
					await dropOtherProjects(tx, chat, undefined);
				}, context);
				return api.commit(...args);
			},
		} as ToolExecutionApi;
		await assert.rejects(
			tool(LIBRARY_OPEN_TOOL).execute({ paths: ["project/lease.pdf"] }, racing, context),
			/The library has no project\/lease\.pdf/,
		);
		assert.deepEqual((await harness.snapshot(Files, chat, context))?.files ?? [], []);
	});
});

test("a project collects its conversations' uploads and artifacts, an artifact of the same name as a new version", async () => {
	await withHarness(async (harness) => {
		const chat = await harness.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		const upload: StoredFile = { sha: sha("e"), name: "photo.jpg", size: 10, type: "image/jpeg", origin: "upload" };
		const plan: StoredFile = { sha: sha("f"), name: "plan.pdf", size: 20, type: "application/pdf", origin: "artifact" };
		assert.equal(
			await harness.commit((tx) => collectIntoProject(tx, chat, [upload], page()), context),
			0,
			"a conversation in no project collects nothing",
		);
		const kitchen = await harness.commit(
			(tx) =>
				editNotes(
					tx,
					{ note: "Kitchen", create: true, summary: "The new kitchen.", project: true },
					page(),
					{
						person: "me@localhost",
					},
					notesNeeds.hasPage,
				),
			context,
		);
		await harness.commit(async (tx) => {
			(await tx.doc(Thread, chat)).project = kitchen.note.id;
		}, context);
		await harness.commit((tx) => collectIntoProject(tx, chat, [upload, plan], page()), context);
		await harness.commit(
			(tx) =>
				collectIntoProject(
					tx,
					chat,
					[
						{ ...upload, sha: sha("1") },
						{ ...plan, sha: sha("2") },
					],
					page(),
				),
			context,
		);
		const data = (await harness.snapshot(Library, String(kitchen.note.id), context)) ?? emptyLibrary();
		assert.deepEqual(
			data.files.map((file) => [file.name, file.versions.length]),
			[
				["photo.jpg", 0],
				["plan.pdf", 1],
				["photo (2).jpg", 0],
			],
		);
		assert.ok(
			data.files.every((file) => file.describing !== undefined),
			"each waits for its description",
		);
	});
});

test("a file a conversation hands its project after it was deleted keeps who added it and when, never the conversation", async () => {
	await withHarness(async (harness) => {
		const chat = await harness.commit(
			async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
			context,
		);
		const kitchen = await harness.commit(
			(tx) =>
				editNotes(
					tx,
					{ note: "Kitchen", create: true, summary: "The new kitchen.", project: true },
					page(),
					{
						person: "me@localhost",
					},
					notesNeeds.hasPage,
				),
			context,
		);
		// The deletion committed while an upload or an artifact was under way.
		await harness.commit(async (tx) => {
			const thread = await tx.doc(Thread, chat);
			thread.project = kitchen.note.id;
			thread.visibility = "deleted";
		}, context);
		const plan: StoredFile = { sha: sha("f"), name: "plan.pdf", size: 20, type: "application/pdf", origin: "artifact" };
		const collected = await harness.commit(async (tx) => {
			const by = await chatSource(tx, chat, { at: 5_000, person: "me@localhost" });
			return collectIntoProject(tx, chat, [plan], by);
		}, context);
		assert.equal(collected, 1);
		const file = (await harness.snapshot(Library, String(kitchen.note.id), context))?.files[0];
		const unnamed = { by: "chat", at: 5_000, person: "me@localhost" };
		assert.deepEqual(file?.added, unnamed);
		assert.deepEqual(file?.current.by, unnamed);
	});
});

test("a file is described by the dev model from what the sandbox read of it, the request naming its language", async () => {
	const { models, roles } = buildModels(FAUX_MODELS);
	const model = roles.light.model;
	const described = await describeFile(
		models,
		model,
		{ name: "lease.pdf", type: "application/pdf", excerpt: { text: "Bail…" }, language: "fr" },
		AbortSignal.timeout(5_000),
		() => {},
	);
	assert.equal(described, "Dev description of lease.pdf.");
	assert.match(FILE_DESCRIPTION_PROMPT, /never what it says/);
	const tidied = await tidySummary(
		models,
		model,
		{ title: "Kitchen", summary: "refaire cuisine" },
		AbortSignal.timeout(5_000),
		() => {},
	);
	assert.equal(tidied, "Dev summary: refaire cuisine");
});

test("the sandbox reads a file in a directory of its own, removed after, as an argument array", async () => {
	const calls: string[][] = [];
	const removed: string[] = [];
	const ok = <T>(value: T) => ({ ok: true as const, value });
	const env = {
		createTempDir: async () => ok("/tmp/describe-1"),
		writeFile: async (path: string) => {
			calls.push(["write", path]);
			return ok(undefined);
		},
		exec: async (
			argv: string[],
			options: { onOutput: (text: string, ctx: unknown, info: { stream: string }) => void },
		) => {
			calls.push(argv);
			options.onOutput('{"text": "Bail de location", "image": "AAAA"}\n', context, { stream: "stdout" });
			return ok({ exitCode: 0 });
		},
		remove: async (path: string) => {
			removed.push(path);
			return ok(undefined);
		},
	} as unknown as ExecutionEnv;
	const excerpt = await excerptFile(
		env,
		{ bytes: new Uint8Array([1, 2]), name: "Bail 2024.PDF", type: "application/pdf", ocr: false },
		context,
	);
	assert.deepEqual(excerpt, { text: "Bail de location", image: { data: "AAAA", mimeType: "image/jpeg" } });
	assert.deepEqual(calls[0], ["write", "/tmp/describe-1/file.pdf"], "the name the file goes by is the app's");
	assert.deepEqual(calls[1]?.slice(0, 3), ["python3", "-I", "-c"]);
	assert.deepEqual(calls[1]?.slice(4), ["/tmp/describe-1/file.pdf", "application/pdf", "image"]);
	assert.deepEqual(removed, ["/tmp/describe-1"]);
});

test("a document whose description failed is no longer said to be described, and is tried again at the next start or once asked for", async (t) => {
	const NOTE = 7;
	t.mock.method(console, "error", () => undefined);
	const ok = <T>(value: T) => ({ ok: true as const, value });
	const env = {
		createTempDir: async () => ok("/tmp/describe-1"),
		writeFile: async () => ok(undefined),
		exec: async (_argv: string[], options: { onOutput: (text: string, ctx: unknown, info: object) => void }) => {
			options.onOutput('{"text": "Bail de location"}\n', context, { stream: "stdout" });
			return ok({ exitCode: 0 });
		},
		remove: async () => ok(undefined),
	} as unknown as ExecutionEnv;
	const { models, roles } = buildModels(FAUX_MODELS);
	/** The files read, each a try at describing it, and whether their bytes are there. */
	const reads: string[] = [];
	let there = false;
	const read = async (named: string) => {
		reads.push(named);
		return there ? new Uint8Array([1]) : assert.fail("its bytes are gone");
	};
	const started = (harness: Harness) =>
		describer(
			{
				harness,
				store: { read } as unknown as Parameters<typeof describer>[0]["store"],
				models,
				model: roles.light.model,
				signal: new AbortController().signal,
			},
			{ reading: () => env, libraries: async () => [NOTE], charge: () => {} },
		);
	await withHarness(async (harness) => {
		const now = () => readLibrary(harness, NOTE, context);
		const change = (made: (data: LibraryData) => LibraryData) =>
			harness.commit(async (tx) => {
				const doc = await tx.doc(Library, String(NOTE), null);
				Object.assign(doc, made(doc));
			}, context);
		const shown = async (compact: boolean) =>
			html(LibrarySection({ note: NOTE, data: await now(), compact, language: "en", timeZone: "UTC" }));
		const failed = async () => (await now()).files[0]?.describing?.failed === true;

		const first = started(harness);
		await change((data) => addToLibrary(data, lease, page(), "separate", "en").data);
		assert.match(await shown(false), /class="spinner".*Describing…/);
		assert.match(await shown(true), /class="spinner".*Describing…/);
		await until(failed, "its description failed");
		assert.deepEqual(reads, [lease.sha]);
		assert.match(await shown(false), /<span class="library-file-description">No description yet\.<\/span>/);
		assert.match(await shown(true), /<span class="library-file-meta">PDF · /);
		for (const compact of [false, true]) {
			assert.doesNotMatch(await shown(compact), /class="spinner"|Describing…/);
		}

		// Another document's change is no reason to try this one again; an empty description saved asks for one.
		const other = { ...lease, sha: sha("b"), name: "quote.pdf" };
		await change((data) => addToLibrary(data, other, page(2_000), "separate", "en").data);
		await until(async () => (await now()).files[1]?.describing?.failed === true, "the other one failed too");
		assert.deepEqual(reads, [lease.sha, other.sha]);
		await change((data) => setDescription(data, 1, "", "en"));
		assert.match(await shown(false), /Describing…/, "asked for again");
		await until(failed, "it failed again");
		assert.deepEqual(reads, [lease.sha, other.sha, lease.sha]);
		// The dev model answers one request at a time: this one alone is left to describe.
		await change((data) => removeFromLibrary(data, 2));
		first.close();

		there = true;
		const next = started(harness);
		await until(async () => (await now()).files[0]?.description !== "", "the next start described it");
		assert.deepEqual(reads, [lease.sha, other.sha, lease.sha, lease.sha]);
		const described = (await now()).files[0];
		assert.equal(described?.description, "Dev description of lease.pdf.");
		assert.equal(described.describing, undefined, "no mark is left");
		next.close();
	});
});

const html = async (node: { toString(): string | Promise<string> } | null) => String(await node?.toString());

const families = () => {
	const data = addToLibrary(emptyLibrary(), lease, page(), "separate").data;
	data.files[0] = { ...(data.files[0] as LibraryData["files"][number]), description: "The flat's lease." };
	return data;
};

test("an open request card offers each file ticked with what it is, and says when the chat read the web first", async () => {
	const call = {
		type: "toolCall" as const,
		id: "call-9",
		name: LIBRARY_REQUEST_TOOL,
		arguments: { paths: ["lease.pdf"] },
	};
	const files = libraryPaths(families());
	const open = await html(
		GrantCard({ call, paths: ["library/lease.pdf"], draw: { post: "/c/4/grants", files, web: true }, language: "en" }),
	);
	assert.match(open, /hx-post="\/c\/4\/grants"/);
	assert.match(open, /type="checkbox" name="path" value="library\/lease\.pdf" checked/);
	assert.match(open, /The flat&#39;s lease\./);
	assert.match(open, /This conversation has used web tools/);
	assert.match(open, /name="decision" value="allow"/);
	const closed = await html(
		GrantCard({
			call,
			paths: ["library/lease.pdf"],
			draw: { answer: { allowed: [], refused: ["library/lease.pdf"] }, files, web: false },
			language: "fr",
		}),
	);
	assert.match(closed, /data-state="closed"/);
	assert.doesNotMatch(closed, /<form/);
	assert.match(closed, /Mamilou demande à lire des documents/);
	assert.equal(
		grantLine({ allowed: ["library/lease.pdf"], refused: ["library/x.pdf"] }, files, "en"),
		"Allowed: lease.pdf\nNot allowed: library/x.pdf",
	);
});

test("a library's section lists its files, each with its description alone, and says when Mamilou describes one", async () => {
	const data = families();
	data.files[0] = { ...(data.files[0] as LibraryData["files"][number]), describedBy: "assistant", yours: "bail" };
	const section = await html(LibrarySection({ note: 2, data, language: "en", timeZone: "UTC" }));
	assert.match(
		section,
		/<h2 id="library-title-2" class="library-title">Documents<\/h2>/,
		"a word, like the page's others",
	);
	assert.match(section, /data-library-upload="\/notes\/2\/files"/);
	assert.match(section, /data-unread="Couldn&#39;t be read\. If it&#39;s a folder, add its files instead\."/);
	assert.match(section, /href="\/notes\/2\/files\/1\/a{64}\/lease\.pdf"/);
	assert.doesNotMatch(section, /Improved by Mamilou|\/yours"/, "who tidied it is not the page's business");
	const describing = addToLibrary(emptyLibrary(), lease, page(), "separate", "en").data;
	assert.match(
		await html(LibrarySection({ note: 2, data: describing, language: "fr", timeZone: "UTC" })),
		/Description en cours/,
	);
});

test("the Documents page lists the family's documents, then the projects' that have any, the archived ones last", async () => {
	const view = await html(
		DocumentsView({
			family: { note: 2, data: families() },
			projects: [
				{ id: 7, title: "Old flat", archived: true, data: families() },
				{ id: 8, title: "Garden", archived: false, data: emptyLibrary() },
				{ id: 9, title: "Kitchen", archived: false, data: families() },
			],
			language: "fr",
			timeZone: "UTC",
		}),
	);
	const headings = [...view.matchAll(/<h2 id="library-title-(\d+)"/g)].map((match) => match[1]);
	assert.deepEqual(headings, ["2", "9", "7"], "a project with no documents is left out");
	assert.match(view, /<h2 id="library-title-2" class="library-title"><svg[^>]*>.*?<\/svg>Famille<\/h2>/);
	assert.match(view, /<a href="\/projects\/9">Kitchen<\/a>/);
	assert.match(view, /Old flat<\/a><span class="badge" data-variant="secondary">Archivé<\/span>/);
	// Each library adds to itself, and its rows' ids name it: the same file id in two of them never collides.
	assert.match(view, /data-library-upload="\/notes\/2\/files"/);
	assert.match(view, /data-library-upload="\/notes\/9\/files"/);
	assert.match(view, /<li class="library-file" id="library-file-9-1" data-search="lease\.pdf [^"]*">/);
	assert.match(view, /hx-get="\/notes\/9\/files\/1\/edit" hx-target="#library-file-9-1" hx-swap="outerHTML"/);
	assert.ok(view.includes("Ajouter des documents"));
	// A row like a note's: the type's icon in its tile, then the name, the description and the line of type, size, date.
	assert.match(
		view,
		/<a class="library-file-link"[^>]*><span class="library-file-icon"><svg.*?<\/svg><\/span><span class="library-file-text"><span class="library-file-name">lease\.pdf<\/span><span class="library-file-description">.*?The flat&#39;s lease\.<\/span><span class="library-file-meta">PDF · [^<]+<\/span><\/span><\/a>/,
	);
});

test("a project's page lists its documents compact, the latest five, then Show all, and the Documents page lists them whole", async () => {
	const DAY = 24 * 60 * 60 * 1000;
	let data = emptyLibrary();
	for (let index = 1; index <= 7; index++) {
		const file = { ...lease, sha: sha(String(index)), name: `quote-${index}.pdf` };
		data = addToLibrary(data, file, page(index * DAY), "separate").data;
	}
	// Each described but the latest, which Mamilou is describing.
	data = { ...data, files: data.files.map(({ describing: _, ...file }) => ({ ...file, description: "A quote." })) };
	data.files[6] = { ...(data.files[6] as LibraryData["files"][number]), describing: {} };
	const section = await html(
		LibrarySection({ note: 9, data, project: true, compact: true, language: "en", timeZone: "UTC" }),
	);
	assert.match(
		section,
		/<h2 id="library-title-9" class="library-title">Documents<span class="badge" data-variant="secondary">7<\/span><\/h2>/,
	);
	assert.match(section, /They read them without asking\./, "what its conversations may read stays under the heading");
	assert.doesNotMatch(section, /library-file-description|>A quote\./, "no description");
	const rows = [
		...section.matchAll(/<li class="library-file" id="library-file-9-(\d+)"[^>]*?( data-extra="true")?>/g),
	].map((row) => [Number(row[1]), row[2] !== undefined]);
	assert.deepEqual(rows, [
		[7, false],
		[6, false],
		[5, false],
		[4, false],
		[3, false],
		[2, true],
		[1, true],
	]);
	// Its name over its type, size and date; while Mamilou describes it, over that.
	assert.match(
		section,
		/<span class="library-file-name">quote-6\.pdf<\/span><span class="library-file-meta">PDF · [^<]+ · 7 Jan 1970<\/span>/,
	);
	assert.match(
		section,
		/<span class="library-file-name">quote-7\.pdf<\/span><span class="library-file-meta"><span class="spinner"><svg.*?<\/svg><\/span>Describing…<\/span>/,
	);
	assert.match(
		section,
		/<li class="show-all"><details id="library-9-all"><summary><span class="show-all-closed">Show all 7 documents<\/span>/,
	);
	assert.match(section, /data-library-upload="\/notes\/9\/files"/, "documents are still added there");
	assert.match(
		section,
		/hx-get="\/notes\/9\/files\/1\/edit" hx-target="#library-file-9-1"/,
		"and described from a row's menu",
	);
	const five = await html(
		LibrarySection({
			note: 9,
			data: { ...data, files: data.files.slice(2) },
			project: true,
			compact: true,
			language: "en",
			timeZone: "UTC",
		}),
	);
	assert.doesNotMatch(five, /show-all|data-extra/);

	const documents = await html(
		DocumentsView({ projects: [{ id: 9, title: "Kitchen", archived: false, data }], language: "en", timeZone: "UTC" }),
	);
	assert.equal(documents.match(/<span class="library-file-description">A quote\.<\/span>/g)?.length, 6);
	assert.match(documents, /<span class="library-file-description"><span class="spinner">.*?<\/span>A quote\.<\/span>/);
	assert.doesNotMatch(documents, /show-all|data-extra|library-files-compact|class="badge"/);
});

test("a document is a line: its type's icon, its name over its description, and a menu whose History opens in the viewer", async () => {
	let data = addToLibrary(
		emptyLibrary(),
		{ ...lease, name: "budget.xlsx", type: "application/zip" },
		page(),
		"separate",
		"en",
	).data;
	data = applyDescription(data, { id: 1, sha: sha("a"), description: "" }, "Le budget de l’année.") ?? data;
	const once = await html(LibrarySection({ note: 2, data, language: "fr", timeZone: "UTC" }));
	assert.match(
		once,
		/<a class="library-file-link" href="\/notes\/2\/files\/1\/a{64}\/budget\.xlsx" download="budget\.xlsx" data-view-file="budget\.xlsx">/,
	);
	assert.match(
		once,
		/<span class="library-file-name">budget\.xlsx<\/span><span class="library-file-description">Le budget de l’année\.<\/span>/,
	);
	assert.match(
		once,
		/<span class="library-file-icon"><svg[^>]*><path d="M15 2H6[^"]*"><\/path><path d="M14 2v4[^"]*"><\/path><path d="M8 13h2">/,
		"a spreadsheet's icon",
	);
	assert.match(once, /aria-label="Actions pour budget\.xlsx"/);
	assert.match(once, />Télécharger<.*>Modifier la description<.*>Supprimer</s);
	assert.doesNotMatch(once, /data-history/, "no history with no earlier version");
	data = addToLibrary(
		data,
		{ ...lease, sha: sha("b"), name: "budget.xlsx", type: "application/zip" },
		page(2_000),
		"version",
	).data;
	const twice = await html(LibrarySection({ note: 2, data, language: "fr", timeZone: "UTC" }));
	assert.match(
		twice,
		/href="\/notes\/2\/files\/1\/history" data-view-file="Historique de budget\.xlsx" data-preview="\/notes\/2\/files\/1\/history" data-history="true"><svg[^>]*>.*?<\/svg>Historique \(1\)/,
	);
	const file = data.files[0];
	assert.ok(file !== undefined);
	const history = await html(LibraryHistory({ note: 2, file, language: "fr", timeZone: "UTC" }));
	assert.match(
		history,
		/En cours, du .*Du .*hx-post="\/notes\/2\/files\/1\/versions\/1000\/restore" hx-target="#notes-main" hx-swap="morph:innerHTML" data-history-restore/s,
	);
	assert.equal(history.match(/data-history-restore/g)?.length, 1, "the version in use is not put back");
	const form = await html(DescriptionForm({ note: 2, file, cancel: "/library/main", language: "fr" }));
	assert.match(form, /^<li class="library-file library-file-editing" id="library-file-2-1"><form/);
});

test("a library's files open as a chat's do: a PDF and a text file in the viewer, a picture in the image viewer", async () => {
	let data = addToLibrary(emptyLibrary(), lease, page(), "separate", "en").data;
	data = addToLibrary(
		data,
		{ sha: sha("b"), name: "notes.md", size: 40, type: "text/markdown" },
		page(2),
		"separate",
	).data;
	data = addToLibrary(
		data,
		{ sha: sha("c"), name: "plan.png", size: 900, type: "image/png" },
		page(3),
		"separate",
	).data;
	data = addToLibrary(
		data,
		{ sha: sha("d"), name: "budget.xlsx", size: 700, type: "application/zip" },
		page(4),
		"separate",
	).data;
	const section = await html(LibrarySection({ note: 2, data, language: "en", timeZone: "UTC" }));
	assert.match(
		section,
		/href="\/notes\/2\/files\/1\/a{64}\/lease\.pdf" download="lease\.pdf" data-view-file="lease\.pdf" data-pdf=""/,
	);
	assert.match(section, /data-view-file="notes\.md" data-preview="\/notes\/2\/files\/2\/previews\/b{64}"/);
	assert.match(section, /href="\/notes\/2\/files\/3\/c{64}\/plan\.png" data-view-image="plan\.png"/);
	// Any other file downloads, or opens in the image viewer by its name in the app pinned to a phone.
	assert.match(section, /download="budget\.xlsx" data-view-file="budget\.xlsx">/);
});

test("a panel file's menu adds it to the documents, as a version when the name is taken, downloads it and deletes it", async () => {
	const upload: StoredFile = { ...lease, sha: sha("9"), origin: "upload" };
	const menu = (file: StoredFile, library: LibraryData, removed: string[] = []) =>
		html(
			PanelBody({
				conversation: 4 as never,
				data: { uploads: [file], outputs: [], notes: [], sources: [] },
				context: { removed, library: { family: { note: 2, data: library }, granted: [], access: true } },
				busy: false,
				language: "en",
			}),
		);
	const fresh = await menu(upload, emptyLibrary());
	assert.match(
		fresh,
		/<div class="dropdown-menu panel-item-action"[^>]*><button[^>]*aria-label="Actions for lease\.pdf"/,
	);
	assert.match(
		fresh,
		/hx-post="\/c\/4\/library" hx-vals="[^"]*&quot;mode&quot;:&quot;separate&quot;[^"]*" hx-swap="none"><svg[^>]*>.*?<\/svg>Add to documents</,
	);
	assert.match(
		fresh,
		/<a role="menuitem" href="\/c\/4\/files\/9{64}\/lease\.pdf" download="lease\.pdf" data-view-file="lease\.pdf">/,
	);
	assert.match(
		fresh,
		/data-variant="destructive" hx-post="\/c\/4\/files\/delete"[^>]*hx-confirm="Delete lease\.pdf\?" data-confirm-detail="It goes from this conversation/,
	);
	const named = await menu(upload, families());
	assert.match(
		named,
		/<div role="heading" aria-level="4"[^>]*>Add to documents<\/div>.*As a new version of lease\.pdf.*As a document of its own/s,
	);
	const there = await menu({ ...upload, sha: sha("a") }, families());
	assert.match(there, /disabled="" aria-disabled="true"><svg[^>]*>.*?<\/svg>In the documents/);
	// Deleted, it is gone from the panel; where the transcript had it, it says so, with no link left.
	assert.doesNotMatch(await menu(upload, emptyLibrary(), [`${sha("9")}/lease.pdf`]), /lease\.pdf/);
	const message = await html(
		MessageFiles({
			conversation: 4 as never,
			files: [upload],
			removed: new Set([`${sha("9")}/lease.pdf`]),
			language: "fr",
		}),
	);
	assert.match(message, /<span class="file-chip file-deleted">.*lease\.pdf.*Supprimé/s);
	assert.doesNotMatch(message, /href=/);
	const draft = await html(
		Composer({ post: "/new/messages", project: { id: 5, title: "Kitchen" }, library: { on: true }, language: "en" }),
	);
	assert.match(draft, /name="project" value="5"/);
	assert.match(draft, /In Kitchen/);
	assert.match(draft, /type="hidden" name="library" value="on"/);
	assert.match(draft, /role="menuitemcheckbox" aria-checked="true" data-composer-switch="library"/);
	const chat = await html(
		Composer({ post: "/c/4/messages", library: { on: false, post: "/c/4/library/access" }, language: "en" }),
	);
	assert.doesNotMatch(chat, /name="library"/, "a conversation's switch posts at once, never with a message");
	assert.match(chat, /aria-checked="false" data-composer-switch="library" data-post="\/c\/4\/library\/access"/);
	assert.doesNotMatch(await html(Composer({ post: "/c/4/messages", language: "en" })), /data-composer-switch/);
});
