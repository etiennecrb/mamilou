// What a person who left the family keeps in the app, once the administrator removes them: the name they gave, on
// what they shared, and nothing else of them. Each part is what the removal's one commit runs for it, here on a
// database of its own.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "mamilou-leaving-"));
delete process.env.MODELS;
process.env.TZ = "Europe/Paris";
delete process.env.EXA_API_KEY;
delete process.env.GOOGLE_MAPS_API_KEY;
delete process.env.SPRITES_TOKEN;
delete process.env.DOCKER_SOCKET;
for (const name of ["SIGN_IN", "ACCESS_TEAM", "ACCESS_AUD", "IDENTITY_HEADER", "TRUSTED_PROXIES", "FAMILY"]) {
	delete process.env[name];
}
delete process.env.OWNER_EMAIL;
after(() => rmSync(process.env.DATA_DIR ?? "", { recursive: true, force: true }));

const { context } = await import("../src/agent/agent.ts");
const { openFileStore } = await import("../src/agent/files.ts");
const { buildModels } = await import("../src/agent/models.ts");
const { forgetProfile, isPicture, nameOf, People, pictureOf, profileOf } = await import("../src/agent/people.ts");
const { forgetDevices, Push, withDevice } = await import("../src/agent/push.ts");
const { ledger } = await import("../src/agent/usage.ts");
const { storedRevisions } = await import("./revisions.ts");

/** The administrator, who stays; Marie, who leaves; Paul, who leaves without ever giving a name. */
const OWNER = "me@localhost";
const MARIE = "marie@localhost";
const PAUL = "paul.durand@example.org";

/** A database of its own, named `name`, as a bare Harness: what the removal's commit runs on. */
async function bare(name: string) {
	const path = join(process.env.DATA_DIR ?? "", `${name}.sqlite`);
	const storage = await openNodeSqliteStorage(path);
	const harness = await Harness.open(storage, { models: buildModels().models, registry: createRegistry() }, context);
	return { path, storage, harness };
}

test("a person who left keeps the name they gave on what they shared, without their picture, and is listed nowhere", async () => {
	const { path, storage, harness } = await bare("people");
	const costs = ledger({
		harness,
		storage,
		context,
		now: () => Date.parse("2029-03-06T09:00:00Z"),
		timeZone: "Europe/Paris",
		ownerOf: async () => OWNER,
	});
	const picture = "ab".repeat(32);
	const people = async () => (await harness.snapshot(People, context)) ?? People.definition.initial();
	try {
		await harness.commit(async (tx) => {
			const doc = await tx.doc(People);
			doc.names = { [OWNER]: "Étienne", [MARIE]: "Mimi" };
			doc.pictures = { [MARIE]: picture };
		}, context);
		assert.ok((await costs.people(await people(), [OWNER])).some((person) => person.email === MARIE));

		await harness.commit(async (tx) => {
			await forgetProfile(tx, MARIE);
			await forgetProfile(tx, PAUL);
		}, context);
		const after = await people();
		assert.equal(nameOf(after, MARIE), "Mimi", "the name she gave still says who wrote what she shared");
		assert.equal(nameOf(after, PAUL), "Paul", "who gave none keeps the one from their address");
		assert.equal(pictureOf(after, MARIE), undefined);
		assert.ok(!isPicture(after, picture), "her picture is nobody's any more, so it is no longer served");
		assert.deepEqual(after.names, { [OWNER]: "Étienne" }, "she is not one of the people");
		assert.deepEqual(after.left, { [MARIE]: "Mimi" }, "and only a name that was given is kept");
		assert.deepEqual(
			(await costs.people(after, [OWNER])).map((person) => person.email),
			[OWNER],
			"the limits form lists her no more",
		);
		assert.ok(
			storedRevisions(path, [People.definition.kind]).every((revision) => !revision.content.includes(picture)),
			"no older revision keeps her picture",
		);

		// Removed again, as the removal's second pass does, nothing changes.
		await harness.commit((tx) => forgetProfile(tx, MARIE), context);
		assert.deepEqual(await people(), after);

		// Back with the same address, the name she gives wins everywhere, and giving none starts afresh.
		const hers = profileOf(harness, openFileStore(join(process.env.DATA_DIR ?? "", "files")), MARIE);
		await hers.setName("Marie-Claire");
		assert.equal(nameOf(await people(), MARIE), "Marie-Claire");
		await hers.setName("");
		assert.equal(nameOf(await people(), MARIE), "Marie", "not the name she left with");
		assert.deepEqual((await people()).left, {});
	} finally {
		await costs.close();
		await harness.close(context);
	}
});

test("a person who left has no device left, and a device someone else has turned notifications on from since stays", async () => {
	const { path, harness } = await bare("push");
	const device = (name: string, person: string, at: number) => ({
		endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
		p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
		auth: "BTBZMqHH6r4Tts7J_aSIgg",
		person,
		language: "fr" as const,
		origin: "https://mamilou.example",
		at,
	});
	const devices = async () => (await harness.snapshot(Push, context))?.devices ?? [];
	try {
		// Marie's phone, the tablet the family shares, which she subscribed first and the owner after her, and his phone.
		await harness.commit(async (tx) => {
			const doc = await tx.doc(Push);
			for (const added of [
				device("marie-phone", MARIE, 1),
				device("tablet", MARIE, 2),
				device("owner-phone", OWNER, 3),
				device("tablet", OWNER, 4),
			]) {
				doc.devices = withDevice(doc.devices, added) ?? doc.devices;
			}
		}, context);
		assert.equal((await devices()).length, 3);

		await harness.commit((tx) => forgetDevices(tx, MARIE), context);
		const kept = await devices();
		assert.deepEqual(
			kept.map(({ endpoint, person }) => `${person} ${endpoint.split("/").at(-1)}`).sort(),
			[`${OWNER} owner-phone`, `${OWNER} tablet`],
			"the tablet is the owner's now, and stays",
		);
		assert.ok(
			storedRevisions(path, [Push.definition.kind]).every((revision) => !revision.content.includes("marie-phone")),
			"no older revision keeps her phone's address",
		);

		await harness.commit((tx) => forgetDevices(tx, MARIE), context);
		assert.deepEqual(await devices(), kept, "again, nothing changes");
	} finally {
		await harness.close(context);
	}
});
