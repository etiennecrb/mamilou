// People end to end: two people on one app, the owner on `localhost` and Marie on `marie.localhost`, as without
// Cloudflare Access. What one keeps is theirs until they share it, a shared conversation is everyone's to read and
// write in, every message says who wrote it, and a project given to the family is the family's with all it holds. The
// dev model stands in for a real one.
import "./instance.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { contentText } from "@earendil-works/pi-ai";
import { type ConversationId, createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { context, openAgent } from "../src/agent/agent.ts";
import { buildModels } from "../src/agent/build-models.ts";
import { handOver } from "../src/agent/hand-over.ts";
import { AppsDoc } from "../src/extensions/cliquet-apps/apps-model.ts";
import { CliquetPeople } from "../src/extensions/cliquet-apps/cliquet-people.ts";
import { NotYours } from "../src/extensions/conversations/conversations.ts";
import { Files } from "../src/extensions/conversations/files.ts";
import { MESSAGE } from "../src/extensions/conversations/message-model.ts";
import { Thread } from "../src/extensions/conversations/threads.ts";
import { NoteError } from "../src/extensions/notes/note-names.ts";
import { Notes } from "../src/extensions/notes/notes.ts";
import { Push } from "../src/extensions/notifications/push.ts";
import { People } from "../src/extensions/people/people.ts";
import { Routines } from "../src/extensions/routines/routines.ts";
import { createApp } from "../src/server/app.tsx";

type Agent = Awaited<ReturnType<typeof openAgent>>;
type Me = ReturnType<Agent["as"]>;

const OWNER = "me@localhost";
const MARIE = "marie@localhost";

/** Starts `my` new chat with `text`, in `project` if given, and waits for its answer. */
async function chat(my: Me, text: string, project?: number): Promise<ConversationId> {
	const id = await my.start({ text, files: [] }, `people-${text.replaceAll(/\W+/g, "-").slice(0, 40)}`, "en", {
		project,
	});
	await (await my.get(id))?.waitForIdle(context);
	return id;
}

/** A request from the owner, or from Marie, who is on her own host. */
function from(person: "owner" | "marie", path: string, post = false): Request {
	const host = person === "owner" ? "localhost" : "marie.localhost";
	return new Request(`http://${host}${path}`, post ? { method: "POST", headers: { "hx-request": "true" } } : {});
}

test("a person's conversations and notes are theirs until they share them, and a shared one is everyone's", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	const me = agent.as(OWNER);
	const marie = agent.as(MARIE);
	try {
		const id = await chat(me, "Please add Dune to my films list");
		const films = (await me.notes.read()).notes.find((note) => note.title === "Films list");
		assert.equal(films?.owner, OWNER, "a note a private conversation starts is its owner's");

		// Marie sees none of it: not in her list, not by its address, not its notes.
		assert.equal((await marie.list("en")).length, 0);
		assert.equal(await marie.get(id), undefined);
		assert.equal((await app.fetch(from("marie", `/c/${id}`))).status, 404);
		assert.equal((await app.fetch(from("marie", `/c/${id}/stream`, true))).status, 404);
		assert.equal((await app.fetch(from("marie", `/notes/${films?.id}`))).status, 404);
		assert.ok(!(await marie.notes.read()).notes.some((note) => note.id === films?.id));
		assert.equal((await app.fetch(from("marie", `/c/${id}/delete`, true))).status, 404);
		await assert.rejects(marie.notes.share(films?.id ?? 0), NoteError, "she cannot give away what she cannot see");
		await assert.rejects(marie.share(id, true), NotYours);
		// Nor does any other change by id reach it, whatever a route lets through.
		await assert.rejects(marie.rename(id, "Mine now"), NotYours);
		await assert.rejects(marie.changeThread(id, "pin"), NotYours);
		await assert.rejects(marie.panel(id), NotYours);
		// The sidebar's foot says who is signed in.
		const page = await (await app.fetch(from("marie", "/"))).text();
		assert.match(
			page,
			/<button id="person" class="person"[^>]*>.*?<span id="person-signed-in" class="sr-only">Signed in as Marie, marie@localhost</,
		);
		assert.match(page, /<span class="person-email">marie@localhost<\/span>/);

		// Shared, it is in Marie's list as the owner's, and she reads and writes in it; its notes stay the owner's.
		assert.equal((await app.fetch(from("owner", `/c/${id}/share`, true))).status, 200);
		const row = (await marie.list("en")).find((summary) => summary.id === id);
		assert.deepEqual([row?.mine, row?.shared, row?.owner.name], [false, true, "Me"]);
		assert.equal((await app.fetch(from("marie", `/c/${id}`))).status, 200);
		assert.ok(!(await marie.notes.read()).notes.some((note) => note.id === films?.id), "its notes stay the owner's");
		const conversation = await marie.get(id);
		assert.ok(conversation);
		await marie.send(conversation, { text: "Please add Heat to my shows list", files: [] }, "marie-heat", "en");
		await conversation.waitForIdle(context);

		// Her message says it is hers, on the page and to the model, which reads her name first.
		const entries = (await conversation.entries({ order: "ascending" }, 100, undefined, context)).items;
		const hers = entries.find((entry) => entry.kind === MESSAGE && (entry.data as { by?: string }).by === MARIE);
		assert.ok(hers, "the message records who wrote it");
		const said = hers.model?.find((message) => message.role === "user");
		assert.match(
			contentText(said?.role === "user" ? said.content : [], " "),
			/^<context>\nSent [^\n]+\.\nThis conversation: \/c\/\d+\n<\/context>\nMarie: Please add Heat/,
		);
		const owners = await (await app.fetch(from("owner", `/c/${id}`))).text();
		assert.match(
			owners,
			/<div class="message-author"><span [^>]*>M<\/span>Marie<\/div>/,
			"the owner sees who wrote it",
		);
		const marieView = await (await app.fetch(from("marie", `/c/${id}`))).text();
		assert.match(marieView, /<div class="message-author"><span [^>]*>M<\/span>Me<\/div>/, "and Marie sees the owner's");
		assert.doesNotMatch(marieView, /<\/span>Marie<\/div>/, "but not her own name on her own message");

		// A note started in a shared conversation is the family's: both read it.
		const shows = (await marie.notes.read()).notes.find((note) => note.title === "Shows list");
		assert.ok(shows, "the note was started");
		assert.equal(shows.owner, undefined);
		assert.ok((await me.notes.read()).notes.some((note) => note.id === shows.id));

		// Only its owner makes it private again, or deletes it.
		assert.equal((await app.fetch(from("marie", `/c/${id}/unshare`, true))).status, 403);
		assert.equal((await app.fetch(from("marie", `/c/${id}/delete`, true))).status, 403);
		assert.equal((await app.fetch(from("owner", `/c/${id}/unshare`, true))).status, 200);
		assert.equal(await marie.get(id), undefined, "private again");
	} finally {
		await agent.close();
	}
});

test("a project given to the family is everyone's, with its conversations, theirs and those started later", async () => {
	const agent = await openAgent();
	const me = agent.as(OWNER);
	const marie = agent.as(MARIE);
	try {
		const trip = await me.projects.create("Granada trip", "A long weekend in Granada.");
		const planning = await chat(me, "Please add Alhambra to my visits list", trip);
		assert.equal(await marie.get(planning), undefined, "a private project's conversation is its owner's");
		assert.ok(!(await marie.notes.read()).notes.some((note) => note.id === trip));
		await assert.rejects(marie.notes.share(trip), NoteError);

		await me.notes.share(trip);
		const note = (await marie.notes.read()).notes.find((candidate) => candidate.id === trip);
		assert.equal(note?.owner, undefined, "the family's now");
		assert.equal(note?.project, true);
		const row = (await marie.list("en")).find((summary) => summary.id === planning);
		assert.deepEqual(row?.project, { id: trip, title: "Granada trip", family: true });
		assert.equal(row?.shared, true);

		// A conversation Marie starts in it is hers, and shared.
		const hers = await chat(marie, "Remember that I want to see the Albaicín", trip);
		const seen = (await me.list("en")).find((summary) => summary.id === hers);
		assert.deepEqual([seen?.mine, seen?.shared, seen?.owner.email], [false, true, MARIE]);

		// Its owner takes their conversation into a project of their own: it is private there.
		const own = await me.projects.create("Taxes", "The yearly return.");
		await me.projects.move(planning, own);
		assert.equal(await marie.get(planning), undefined);
		await assert.rejects(marie.projects.move(hers, own), NoteError, "Marie's cannot go in his private project");
		await assert.rejects(me.projects.move(hers, own), NotYours, "nor can he move hers");
	} finally {
		await agent.close();
	}
});

/** The first bytes of a PNG, which is all that says a file is one. */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

/** Settings' upload of a picture, as htmx sends the form app/settings.js filled with the square it drew. */
function picture(person: "owner" | "marie", bytes: Uint8Array<ArrayBuffer>): Request {
	const request = from(person, "/settings/picture", true);
	const form = new FormData();
	form.set("picture", new Blob([bytes], { type: "image/jpeg" }), "picture.jpg");
	return new Request(request, { body: form });
}

test("a person's picture is everyone's to see in place of their initial, and only a picture is kept or served", async () => {
	const agent = await openAgent();
	const app = createApp(agent);
	const me = agent.as(OWNER);
	const marie = agent.as(MARIE);
	try {
		const set = await app.fetch(picture("marie", PNG));
		assert.equal(set.status, 200);
		const sha = (await marie.people()).pictures?.[MARIE];
		assert.ok(sha, "it is kept, by its hash");
		// The answer is Settings' picture, and the sidebar's foot out of band.
		const answer = await set.text();
		assert.match(answer, new RegExp(`^<div id="settings-picture"[^>]*><img [^>]*src="/pictures/${sha}"`));
		assert.match(
			answer,
			new RegExp(`<button id="person" class="person"[^>]* hx-swap-oob="innerHTML"><img [^>]*src="/pictures/${sha}"`),
		);
		assert.match(answer, /hx-post="\/settings\/picture\/remove"/);

		// Anyone in the family sees it: served to the owner, and on her shared conversation's row in the owner's list.
		const served = await app.fetch(from("owner", `/pictures/${sha}`));
		assert.equal(served.status, 200);
		assert.equal(served.headers.get("content-type"), "image/png");
		assert.deepEqual(new Uint8Array(await served.arrayBuffer()), PNG);
		const id = await chat(marie, "Hello there");
		await marie.share(id, true);
		const page = await (await app.fetch(from("owner", "/"))).text();
		assert.match(
			page,
			new RegExp(`<img class="thread-whose object-cover" src="/pictures/${sha}" alt="Shared by Marie"/>`),
		);
		assert.equal((await me.list("en")).find((row) => row.id === id)?.owner.picture, sha);

		// Only a picture: what is not one is refused and leaves hers as it was, and no other stored file is served here.
		const refused = await app.fetch(picture("marie", new TextEncoder().encode("<svg></svg>")));
		assert.deepEqual(
			[refused.status, refused.headers.get("app-reason"), await refused.text()],
			[415, "1", "This picture can't be read: try a JPEG or PNG one."],
		);
		assert.equal((await marie.people()).pictures?.[MARIE], sha);
		assert.equal((await app.fetch(picture("marie", new Uint8Array(300_000)))).status, 413, "past MAX_BODY");
		const upload = await agent.upload(Readable.from([new TextEncoder().encode("a private note")]), "note.txt");
		assert.ok(upload.ok);
		assert.equal((await app.fetch(from("owner", `/pictures/${upload.file.sha}`))).status, 404);
		assert.equal((await app.fetch(from("owner", "/pictures/not-a-hash"))).status, 404);

		// Removed, her initial is back.
		const removed = await app.fetch(from("marie", "/settings/picture/remove", true));
		assert.equal(removed.status, 200);
		assert.match(await removed.text(), /<span class="person-mark size-12 text-lg" aria-hidden="true">M<\/span>/);
		assert.equal((await marie.people()).pictures?.[MARIE], undefined);
		assert.equal((await app.fetch(from("owner", `/pictures/${sha}`))).status, 404);
	} finally {
		await agent.close();
	}
});

test("a picture outlives the start's sweep, which removes the one it replaced", async () => {
	let agent = await openAgent();
	const marie = agent.as(MARIE);
	const old = Uint8Array.from([...PNG, 9]);
	assert.ok(await marie.setPicture([old]));
	const replaced = (await marie.people()).pictures?.[MARIE] ?? "";
	assert.ok(await marie.setPicture([PNG]));
	const sha = (await marie.people()).pictures?.[MARIE] ?? "";
	// Both are older than the day an unlisted file is kept for; a canary nobody lists says when the sweep is done.
	const canary = agent.filePath("c".repeat(64));
	writeFileSync(canary, "");
	const longAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
	for (const path of [agent.filePath(sha), agent.filePath(replaced), canary]) {
		utimesSync(path, longAgo, longAgo);
	}
	await agent.close();

	agent = await openAgent();
	try {
		for (let tries = 0; existsSync(canary) && tries < 100; tries += 1) {
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		assert.ok(!existsSync(canary), "the sweep ran");
		assert.ok(existsSync(agent.filePath(sha)), "her picture is kept");
		assert.ok(!existsSync(agent.filePath(replaced)), "the one it replaced is not");
	} finally {
		await agent.close();
	}
});

test("when the owner's address changes, their conversations, notes, routines, stars, name, picture, devices, Cliquet account and apps follow it", async () => {
	const agent = await openAgent();
	const me = agent.as(OWNER);
	const id = await chat(me, "Please add Paddington to my films list");
	await me.changeThread(id, "pin");
	await me.setName("Étienne");
	assert.ok(await me.setPicture([PNG]));
	const device = {
		endpoint: "https://fcm.googleapis.com/fcm/send/owner-phone",
		p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
		auth: "BTBZMqHH6r4Tts7J_aSIgg",
	};
	assert.ok(await me.push.add(device, "fr", "https://mamilou.example"));
	const sha = (await me.people()).pictures?.[OWNER];
	await agent.close();

	// As at the start after OWNER_EMAIL changed: the agent hands over on its own, before any request.
	const path = join(process.env.DATA_DIR ?? "", "app.sqlite");
	const registry = createRegistry();
	const harness = await Harness.open(
		await openNodeSqliteStorage(path),
		{ models: buildModels().models, registry },
		context,
	);
	try {
		// Their account in Cliquet, as kept when they first used the family's apps, their own list and the apps they hid.
		const films = { app: "me-4k2/films", owner: "me-4k2", description: "Films to see.", roles: [] };
		await harness.commit(async (tx) => {
			(await tx.doc(CliquetPeople)).people[OWNER] = { account: { login: "me-4k2", email: "me@localhost.invalid" } };
			const apps = await tx.doc(AppsDoc);
			apps.people = { [OWNER]: { own: [films] }, [MARIE]: { own: [] } };
			apps.hidden = { [OWNER]: ["family/old-chores"], [MARIE]: ["family/shopping"] };
			(await tx.doc(Thread, id)).archivedBy = [OWNER, MARIE, "etienne@example.org"];
			const rule = { repeat: "daily", time: "07:30" } as const;
			const by = { setBy: OWNER, setAt: 1, changedBy: OWNER, changedAt: 1 };
			(await tx.doc(Routines)).routines = [
				{ id: 1, title: "Morning", prompt: "Say hello", rule, owner: OWNER, ...by },
				{ id: 2, title: "Bins", prompt: "Which bin?", rule, muted: [OWNER, MARIE, "etienne@example.org"], ...by },
				{ id: 3, title: "Reading", prompt: "A book", rule, owner: MARIE, ...by, setBy: MARIE, changedBy: MARIE },
			];
		}, context);
		await handOver(harness, "etienne@example.org");
		assert.deepEqual((await harness.snapshot(CliquetPeople, context))?.people, {
			"etienne@example.org": { account: { login: "me-4k2", email: "me@localhost.invalid" } },
		});
		const apps = await harness.snapshot(AppsDoc, context);
		assert.deepEqual(apps?.people, { "etienne@example.org": { own: [films] }, [MARIE]: { own: [] } });
		assert.deepEqual(
			apps?.hidden,
			{ "etienne@example.org": ["family/old-chores"], [MARIE]: ["family/shopping"] },
			"what they hid stays hidden, and nobody else's moves",
		);
		const thread = await harness.snapshot(Thread, id, context);
		assert.equal(thread?.owner, "etienne@example.org");
		assert.deepEqual(thread?.pinnedBy, ["etienne@example.org"]);
		assert.deepEqual(thread?.archivedBy, ["etienne@example.org", MARIE], "once, under one address");
		const routines = (await harness.snapshot(Routines, context))?.routines ?? [];
		assert.deepEqual(
			routines.map(({ owner, setBy, changedBy, muted }) => [owner, setBy, changedBy, muted]),
			[
				["etienne@example.org", "etienne@example.org", "etienne@example.org", undefined],
				[undefined, "etienne@example.org", "etienne@example.org", ["etienne@example.org", MARIE]],
				[MARIE, MARIE, MARIE, undefined],
			],
			"their routines, what they set up and what they muted are theirs, and nobody else's change",
		);
		const notes = (await harness.snapshot(Notes, context))?.notes ?? [];
		assert.ok(notes.filter((note) => note.owner !== undefined).every((note) => note.owner === "etienne@example.org"));
		assert.ok(notes.some((note) => note.title === "Films list" && note.owner === "etienne@example.org"));
		const people = await harness.snapshot(People, context);
		assert.equal(people?.owner, "etienne@example.org");
		assert.deepEqual(people?.names, { "etienne@example.org": "Étienne" });
		assert.equal(people?.pictures?.["etienne@example.org"], sha, "and so does their picture");
		assert.equal(people?.pictures?.[OWNER], undefined);
		const devices = (await harness.snapshot(Push, context))?.devices ?? [];
		assert.deepEqual(
			devices.map((kept) => kept.person),
			["etienne@example.org"],
			"their phone is still theirs",
		);
		// Again with the same address, nothing moves.
		await handOver(harness, "etienne@example.org");
		assert.equal((await harness.snapshot(Thread, id, context))?.owner, "etienne@example.org");
	} finally {
		await harness.close(context);
	}
});

/** Opens the database as the app would, between two starts, to set up what an older release left. */
async function between(change: (harness: Harness) => Promise<void>): Promise<void> {
	const path = join(process.env.DATA_DIR ?? "", "app.sqlite");
	const harness = await Harness.open(
		await openNodeSqliteStorage(path),
		{ models: buildModels().models, registry: createRegistry() },
		context,
	);
	try {
		await change(harness);
	} finally {
		await harness.close(context);
	}
}

test("a conversation that leaves a private project, shared or moved, takes none of the project's files with it", async () => {
	const bytes = "The caterer's quote";
	const quote = createHash("sha256").update(bytes).digest("hex");
	mkdirSync(join(process.env.DATA_DIR ?? "", "files"), { recursive: true });
	writeFileSync(join(process.env.DATA_DIR ?? "", "files", quote), bytes);
	let agent = await openAgent();
	const party = await agent.as(OWNER).projects.create("Surprise party", "For Marie's birthday.");
	const plans = await chat(agent.as(OWNER), "Please add balloons to my party list", party);
	await agent.close();
	/** The project's quote, as library_open lists it in a conversation of the project. */
	const opened = async (harness: Harness) =>
		harness.commit(async (tx) => {
			(await tx.doc(Files, plans)).files = [
				{
					sha: quote,
					name: "quote.pdf",
					size: bytes.length,
					type: "application/pdf",
					origin: "library",
					library: { note: party, file: 1, dir: "project" },
				},
			];
		}, context);

	await between(opened);
	agent = await openAgent();
	try {
		assert.ok(await agent.as(OWNER).file(plans, quote), "in the project, its conversation has the quote");
		await agent.as(OWNER).share(plans, true);
		assert.ok(await agent.as(MARIE).get(plans), "the conversation is the family's now");
		assert.equal(await agent.as(MARIE).file(plans, quote), undefined, "but not the private project's quote");
		assert.equal(await agent.as(OWNER).file(plans, quote), undefined);
	} finally {
		await agent.close();
	}

	// One an older release shared with the file still listed loses it at the next start.
	await between(opened);
	agent = await openAgent();
	try {
		assert.equal(await agent.as(MARIE).file(plans, quote), undefined);
	} finally {
		await agent.close();
	}
});
