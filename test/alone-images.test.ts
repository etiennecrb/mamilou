// The images on Pi Durable alone, without the app: a picture of Wikimedia Commons is fetched, kept by whoever keeps the
// files, and shown with its credit. Commons is a stand-in here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { commonsExtension, SHOW_IMAGES_TOOL } from "../src/extensions/images/commons.ts";
import { alone, textOf } from "./alone-fixture.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const FLAG = {
	title: "File:Flag of Bhutan.svg",
	imageinfo: [{ mime: "image/svg+xml", thumburl: "https://thumb.wikimedia.org/thumb/flag.png", thumbwidth: 1280 }],
};

test("on its own, the images extension fetches a picture, has it kept and shows it with its credit", async () => {
	const kept: { name: string; bytes: Uint8Array }[] = [];
	const extension = commonsExtension({
		folder: undefined,
		contact: undefined,
		fetch: async (url) =>
			new URL(String(url)).hostname === "commons.wikimedia.org"
				? Response.json({ query: { pages: [FLAG] } })
				: new Response(PNG),
		keep: async (_api, bytes, name) => {
			kept.push({ name, bytes });
			return { name, size: bytes.byteLength };
		},
	});
	const { call, close } = await alone([extension]);
	try {
		const images = [{ file: "File:Flag of Bhutan.svg", caption: "The flag" }];
		const { read, result } = await call(SHOW_IMAGES_TOOL, { images });
		assert.match(read, /find_images searches Wikimedia Commons/);
		assert.doesNotMatch(read, /save_image/, "with no computer, none is saved for a document");
		assert.deepEqual(
			kept.map(({ name, bytes }) => [name, [...bytes]]),
			[["Flag of Bhutan.png", [...PNG]]],
		);
		assert.match(textOf(result), /1\. Shown, credited "Flag of Bhutan", license not stated, via Wikimedia Commons/);
		const [picture] = (result.details as { pictures: { asset: unknown; shown: boolean; caption: string }[] }).pictures;
		assert.deepEqual(picture?.asset, { name: "Flag of Bhutan.png", size: PNG.byteLength });
		assert.deepEqual([picture?.shown, picture?.caption], [true, "The flag"]);
	} finally {
		await close();
	}
});
