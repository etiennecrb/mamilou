// The maps the assistant shows: what a `show_map` call may name, and the one frame the page then allows.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

// Read by config.ts when it is first imported, so before anything that imports it.
process.env.GOOGLE_MAPS_EMBED_KEY = "browser-key";
const { mapExtension, mapOf } = await import("../src/extensions/maps/map.ts");
const { createApp } = await import("../src/server/app.tsx");
const { toolLabel } = await import("../src/ui/tool-name.ts");

const showMap = async (args: Record<string, unknown>) => {
	const tool = mapExtension().tools?.[0];
	assert.ok(tool);
	assert.equal(tool.name, "show_map");
	return mapOf((await tool.execute(args, {} as never, {} as never)).details);
};

test("a place or a route becomes a map, with Place IDs written as the Embed API takes them", async () => {
	assert.deepEqual(await showMap({ place: "places/ChIJy_2BZIXq9EcRQjG7Yy6sCBE" }), {
		mode: "place",
		place: "place_id:ChIJy_2BZIXq9EcRQjG7Yy6sCBE",
	});
	assert.deepEqual(await showMap({ place: " 3 rue du 24 février 1848, Villeurbanne " }), {
		mode: "place",
		place: "3 rue du 24 février 1848, Villeurbanne",
	});
	assert.deepEqual(
		await showMap({
			origin: "place_id:ChIJ6565bIDq9EcROfoa2KhF9Do",
			destination: "Lyon Airport",
			travelMode: "transit",
		}),
		{
			mode: "directions",
			origin: "place_id:ChIJ6565bIDq9EcROfoa2KhF9Do",
			destination: "Lyon Airport",
			travelMode: "transit",
		},
	);
	assert.equal((await showMap({ origin: "Lyon", destination: "Annecy" }))?.mode, "directions");
	assert.equal((await showMap({ origin: "Lyon", destination: "Annecy", travelMode: "rocket" }))?.mode, "directions");
});

test("a map that names no place, half a route, or a place and a route is refused", async () => {
	await assert.rejects(showMap({}), /Give a place, or an origin and a destination/);
	await assert.rejects(showMap({ origin: "Lyon" }), /The destination is missing/);
	await assert.rejects(showMap({ place: "Lyon", origin: "Lyon", destination: "Annecy" }), /not both/);
	await assert.rejects(showMap({ place: "place_id:<script>" }), /not a Place ID/);
	await assert.rejects(showMap({ place: "x".repeat(301) }), /longer than 300 characters/);
});

test("the map's guidance sends public transport to the map rather than to memory", async () => {
	const guide = String(await mapExtension().sections?.[0]?.render({} as never, {} as never));
	assert.match(guide, /show_map puts an interactive Google map in your answer where you call it/);
	assert.match(guide, /transit route rather than giving lines, stops or times from memory/);
	assert.equal(toolLabel("fr", "show_map"), "Affichage d’une carte");
});

test("with a key to draw maps with, the page allows Google's frame and nothing else from Google", async () => {
	const response = await createApp({} as never).fetch(new Request("http://localhost/healthz"));
	const policy = response.headers.get("content-security-policy") ?? "";
	// Beside the app's own frames, which draw the family's apps' screens.
	assert.match(policy, /frame-src 'self' https:\/\/www\.google\.com;/);
	assert.match(policy, /script-src 'self' 'wasm-unsafe-eval';/);
	assert.match(policy, /img-src 'self' data:;/);
	assert.equal(response.headers.get("referrer-policy"), "no-referrer");
});
