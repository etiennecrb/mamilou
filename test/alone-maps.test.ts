// The maps on Pi Durable alone, without the app: the model reads when a map helps, and its call shows one.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAP_TOOL, mapExtension, mapOf } from "../src/extensions/maps/map.ts";
import { alone, textOf } from "./alone-fixture.ts";

test("on its own, the maps extension shows the place the model names", async () => {
	const { call, close } = await alone([mapExtension()]);
	try {
		const { read, result } = await call(MAP_TOOL, { place: "Lyon, France" });
		assert.match(read, /show_map puts an interactive Google map in your answer/);
		assert.equal(result.isError, false);
		assert.match(textOf(result), /^The map is in the conversation/);
		assert.deepEqual(mapOf(result.details), { mode: "place", place: "Lyon, France" });
	} finally {
		await close();
	}
});
