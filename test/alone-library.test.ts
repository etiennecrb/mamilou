// The library on Pi Durable, with the approvals and none of the app, as another assistant would put them together: a
// family's file is read once the person allows it, a project's without asking and never once the conversation left it,
// and a project keeps its conversations' files.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { JsonObject } from "@earendil-works/pi-ai";
import type { ConversationId } from "@earendil-works/pi-durable";
import { allowed } from "../src/extensions/approvals/gate.ts";
import {
	addToLibrary,
	dropOtherProjects,
	fileKey,
	type GivenFile,
	LIBRARY_OPEN_TOOL,
	LIBRARY_REQUEST_TOOL,
	Library,
	type Source,
	writeLibrary,
} from "../src/extensions/library/library.ts";
import type { LibraryNeeds } from "../src/extensions/library/library-needs.ts";
import { collectIntoProject, libraryApprovals, libraryExtension } from "../src/extensions/library/library-tools.ts";
import { textOf } from "./alone-fixture.ts";
import { asking } from "./asking-fixture.ts";

const FAMILY = 1;
const KITCHEN = 2;
const PAGE: Source = { by: "page", at: 1_000 };
const pdf = (name: string, digit: string) => ({
	sha: digit.repeat(64),
	name,
	size: 1200,
	type: "application/pdf",
});
const LEASE = "library/lease.pdf";
const QUOTE = "project/quote.pdf";

/** The library in one conversation of the project Kitchen, whose files the test keeps, held by the approvals or not. */
async function kitchen({ gate = true }: { gate?: boolean } = {}) {
	const place: { project: number | undefined } = { project: KITCHEN };
	/** What runs as a commit of the library's starts to list files, as something another commit did just before. */
	const meanwhile: { run: () => void } = { run: () => {} };
	let files: GivenFile[] = [];
	const needs: Pick<
		LibraryNeeds,
		"librariesOf" | "filledBy" | "projectOf" | "filesOf" | "listFiles" | "dropFiles" | "allowed"
	> = {
		librariesOf: async () => ({
			family: FAMILY,
			project: place.project === undefined ? undefined : { note: place.project, title: "Kitchen" },
		}),
		filledBy: async () => place.project,
		projectOf: async () => {
			meanwhile.run();
			return place.project;
		},
		filesOf: async () => files,
		listFiles: async (_tx, _id, given) => {
			const keys = new Set(given.map(({ library }) => fileKey(library.note, library.file)));
			files = [...files.filter(({ library }) => !keys.has(fileKey(library.note, library.file))), ...given];
		},
		dropFiles: async (_tx, _id, leaves) => {
			files = files.filter((file) => !leaves(file));
		},
		allowed,
	};
	const app = await asking(
		[libraryExtension(needs)],
		libraryApprovals(needs, () => app.harness),
		{ gate },
	);
	const add = (note: number, file: ReturnType<typeof pdf>) =>
		app.harness.commit(
			(tx) => writeLibrary(tx, note, (data) => addToLibrary(data, file, PAGE, "separate").data),
			context,
		);
	await add(FAMILY, pdf("lease.pdf", "a"));
	await add(KITCHEN, pdf("quote.pdf", "b"));
	return {
		...app,
		needs,
		place,
		meanwhile,
		/** What the conversation lists of the libraries. */
		listed: () => files.map(({ name, library }) => `${library.dir}/${name}`),
		/** What a call of `tool` gives. */
		async use(tool: string, args: JsonObject = {}) {
			const { read, result } = await app.call(tool, args);
			return { read, text: textOf(result), isError: result.isError };
		},
	};
}

test("a project's file opens without asking, and the family's once the person allowed it", async () => {
	const app = await kitchen();
	const { text: refused, read } = await app.use(LIBRARY_OPEN_TOOL, { paths: [LEASE, QUOTE] });
	assert.match(read, /lease\.pdf/, "the prompt's index lists the family's files");
	assert.match(refused, /Opened project\/quote\.pdf:.*Not allowed in this conversation yet: library\/lease\.pdf/);
	assert.deepEqual(app.listed(), [QUOTE]);

	assert.deepEqual(await app.card(LIBRARY_REQUEST_TOOL, { paths: [LEASE] }), { paths: [LEASE] });
	assert.deepEqual(app.listed(), [QUOTE], "nothing is given before the yes");
	assert.equal(await app.decide(LIBRARY_REQUEST_TOOL, "once", [LEASE]), "sent");
	assert.match((await app.result()).text, /The person allows library\/lease\.pdf/);
	assert.deepEqual(app.listed(), [QUOTE, LEASE]);
	assert.match((await app.use(LIBRARY_OPEN_TOOL, { paths: [LEASE] })).text, /Opened library\/lease\.pdf/);
	assert.deepEqual(app.listed(), [QUOTE, LEASE], "listed once");
	await app.close();
});

test("a no, a yes to no file, or no approvals at all, give nothing", async () => {
	for (const [answer, choice] of [
		["refuse", undefined],
		["once", []],
	] as const) {
		const app = await kitchen();
		await app.card(LIBRARY_REQUEST_TOOL, { paths: [LEASE] });
		await app.decide(LIBRARY_REQUEST_TOOL, answer, choice === undefined ? undefined : [...choice]);
		await app.result();
		assert.deepEqual(app.listed(), []);
		await app.close();
	}
	const unasked = await kitchen({ gate: false });
	const { text, isError } = await unasked.use(LIBRARY_REQUEST_TOOL, { paths: [LEASE] });
	assert.equal(isError, true);
	assert.match(text, /Nobody allowed this request/);
	assert.deepEqual(unasked.listed(), []);
	await unasked.close();
});

test("a project's files don't follow the conversation out of it, even one opened as it leaves", async () => {
	const app = await kitchen();
	// It leaves its project once the call read its libraries, before the commit that lists the file.
	app.meanwhile.run = () => {
		app.place.project = undefined;
	};
	const { text, isError } = await app.use(LIBRARY_OPEN_TOOL, { paths: [QUOTE] });
	assert.equal(isError, true);
	assert.match(text, /The library has no project\/quote\.pdf/);
	assert.deepEqual(app.listed(), []);

	app.meanwhile.run = () => {};
	app.place.project = KITCHEN;
	await app.use(LIBRARY_OPEN_TOOL, { paths: [QUOTE] });
	const leave = (project: number | undefined) =>
		app.harness.commit((tx) => dropOtherProjects(app.needs, tx, app.root.id, project), context);
	await leave(KITCHEN);
	assert.deepEqual(app.listed(), [QUOTE], "still in it");
	await leave(undefined);
	assert.deepEqual(app.listed(), []);
	await app.close();
});

test("a project keeps what its conversations are given and hand over, and a conversation in none keeps nothing", async () => {
	const app = await kitchen();
	const collect = (id: ConversationId) =>
		app.harness.commit(
			(tx) =>
				collectIntoProject(
					app.needs,
					tx,
					id,
					[
						{ ...pdf("plan.pdf", "c"), origin: "upload" },
						{ ...pdf("quote.pdf", "d"), origin: "artifact" },
						{ ...pdf("logo.pdf", "e"), origin: "asset" },
					],
					{ by: "chat", at: 2_000, conversation: id },
				),
			context,
		);
	const kept = async () =>
		((await app.harness.snapshot(Library, String(KITCHEN), context))?.files ?? []).map(
			({ name, versions }) => `${name} +${versions.length}`,
		);
	assert.equal(await collect(app.root.id), 2);
	assert.deepEqual((await kept()).sort(), ["plan.pdf +0", "quote.pdf +1"]);
	app.place.project = undefined;
	assert.equal(await collect(app.root.id), 0);
	assert.equal((await kept()).length, 2);
	await app.close();
});
