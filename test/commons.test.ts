// Pictures from Wikimedia Commons: what a search lists, how a picture shown or saved becomes an asset of the
// conversation, and that nothing but Commons and its picture hosts is ever reached. Commons is a fake here: `npm test`
// has no network.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import {
	ASSETS_DIR,
	type AssetDetails,
	keepAsset,
	type ShownPictures,
	type StoredFile,
} from "../src/extensions/conversations/files.ts";
import {
	cleanCaption,
	commonsExtension,
	FIND_IMAGES_TOOL,
	fileTitle,
	SAVE_IMAGE_TOOL,
	SHOW_IMAGES_TOOL,
} from "../src/extensions/images/commons.ts";
import { openFileStore } from "../src/shared/file-store.ts";
import { toolLabel } from "../src/ui/tool-name.ts";

const context = BACKGROUND_CONTEXT;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const THUMB =
	"https://thumb.wikimedia.org/wikipedia/commons/thumb/9/91/Flag_of_Bhutan.svg/1280px-Flag_of_Bhutan.svg.png";

/**
 * Commons as the tools see it: the API's answer, the same for every request or by the request's address, then the
 * picture's bytes, recording every request.
 */
function fakeCommons(api: unknown, picture: () => Response = () => new Response(PNG)) {
	const requests: { url: URL; agent: string | null }[] = [];
	const fetch = async (input: string | URL | Request, init?: RequestInit) => {
		const url = new URL(String(input));
		requests.push({ url, agent: new Headers(init?.headers).get("user-agent") });
		const answer = typeof api === "function" ? api(url) : api;
		return url.hostname === "commons.wikimedia.org" ? Response.json(answer) : picture();
	};
	return { fetch: fetch as typeof globalThis.fetch, requests };
}

/** The tools, with a computer to save pictures for unless `computer` is false. */
const tools = (fetch: typeof globalThis.fetch, computer = true, contact?: string) => {
	const store = openFileStore(mkdtempSync(join(tmpdir(), "mamilou-commons-")));
	const extension = commonsExtension({
		folder: computer ? ASSETS_DIR : undefined,
		contact,
		fetch,
		keep: (api, bytes, name, context) => keepAsset(store, api, context, bytes, name),
	});
	const find = extension.tools?.find((tool) => tool.name === FIND_IMAGES_TOOL);
	const show = extension.tools?.find((tool) => tool.name === SHOW_IMAGES_TOOL);
	assert.ok(find !== undefined && show !== undefined);
	const save = extension.tools?.find((tool) => tool.name === SAVE_IMAGE_TOOL);
	return { store, find, show, save, names: extension.tools?.map((tool) => tool.name), guide: extension.sections?.[0] };
};

/** A tool call's API around one conversation's `conversations.files` document, with a workspace or without. */
function toolApi(doc: { files: StoredFile[] }, workspace = true) {
	return {
		conversationId: 3,
		env: workspace ? {} : undefined,
		commit: async (change: (tx: unknown) => unknown) => change({ doc: async () => doc }),
	} as unknown as ToolExecutionApi;
}

const textOf = (result: { output?: readonly { type: string; text?: string }[] }) =>
	(result.output ?? []).map((part) => part.text ?? "").join("");

/** The arguments of a `show_images` call for one file. */
const one = (file: string, caption = "Bhutan's flag") => ({ images: [{ file, caption }] });

/** The pictures a `show_images` call showed. */
const shownIn = (result: { details?: unknown }) => (result.details as ShownPictures).pictures;

test("a search lists Commons' pictures best match first, with their credit as plain text", async () => {
	const commons = fakeCommons({
		query: {
			// Commons sends them in no particular order: `index` is the rank.
			pages: [
				{
					title: "File:Pont du Gard 004.jpg",
					index: 2,
					imageinfo: [
						{
							width: 2578,
							height: 1926,
							mime: "image/jpeg",
							extmetadata: {
								ImageDescription: { value: "Pont du Gard, France" },
								Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:MJJR">Marc Ryckaert</a>' },
								LicenseShortName: { value: "CC BY 2.5" },
							},
						},
					],
				},
				{
					title: "File:Pont du Gard BLS.jpg",
					index: 1,
					imageinfo: [
						{
							width: 12648,
							height: 4882,
							mime: "image/jpeg",
							extmetadata: {
								ImageDescription: { value: "<p>The <b>Pont du Gard</b>, a Roman aqueduct &amp; bridge.</p>" },
								Artist: {
									value: '<a href="//commons.wikimedia.org/wiki/User:Benh">Benh LIEU SONG</a> (<a>Flickr</a>)',
								},
								LicenseShortName: { value: "CC BY-SA 3.0" },
							},
						},
					],
				},
			],
		},
	});
	const { find } = tools(commons.fetch);
	const text = textOf(await find.execute({ query: " Pont du  Gard " }, {} as never, context));
	assert.equal(
		text,
		[
			"- File:Pont du Gard BLS.jpg: 12648×4882 JPEG, by Benh LIEU SONG (Flickr), CC BY-SA 3.0. The Pont du Gard, a Roman aqueduct & bridge.",
			"- File:Pont du Gard 004.jpg: 2578×1926 JPEG, by Marc Ryckaert, CC BY 2.5. Pont du Gard, France",
		].join("\n"),
	);
	const [request] = commons.requests;
	assert.equal(request?.url.origin, "https://commons.wikimedia.org");
	assert.equal(request?.url.searchParams.get("gsrsearch"), "Pont du Gard filetype:bitmap|drawing");
	assert.equal(request?.url.searchParams.get("gsrlimit"), "8");
	assert.match(request?.agent ?? "", /^Mamilou\/\S+ \(.+\)/, "Wikimedia asks every client to name itself");

	const none = tools(fakeCommons({ batchcomplete: true }).fetch);
	assert.equal(
		textOf(await none.find.execute({ query: "qwxz" }, {} as never, context)),
		"Wikimedia Commons has no picture for qwxz.",
	);
});

/** Commons' answer for a drawing, which comes as a PNG thumbnail. */
const FLAG = {
	query: {
		pages: [
			{
				title: "File:Flag of Bhutan.svg",
				imageinfo: [
					{
						width: 900,
						height: 600,
						mime: "image/svg+xml",
						thumburl: `${THUMB}?utm_source=commons.wikimedia.org`,
						thumbwidth: 1280,
						thumbheight: 853,
						extmetadata: {
							ObjectName: { value: "Flag of Bhutan" },
							Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:X">Drawn by X</a> &amp; Y' },
							LicenseShortName: { value: "Public domain" },
						},
					},
				],
			},
		],
	},
};

test("a picture shown is fetched from Wikimedia's hosts, kept as an asset named for what came, and listed once", async () => {
	const commons = fakeCommons(FLAG);
	const { store, show } = tools(commons.fetch);
	const doc = { files: [] as StoredFile[] };
	const result = await show.execute(one("Flag_of_Bhutan.svg"), toolApi(doc), context);
	const [details] = shownIn(result);
	assert.ok(details !== undefined);

	// A drawing comes as a PNG, and is named so.
	assert.deepEqual(details.asset, {
		sha: details.asset.sha,
		name: "Flag of Bhutan.png",
		size: PNG.byteLength,
		type: "image/png",
		origin: "asset",
	});
	assert.deepEqual(await store.read(details.asset.sha), Buffer.from(PNG));
	assert.deepEqual(details.source, {
		site: "Wikimedia Commons",
		url: "https://commons.wikimedia.org/wiki/File:Flag_of_Bhutan.svg",
		title: "Flag of Bhutan",
		author: "Drawn by X & Y",
		license: "Public domain",
	});
	assert.equal(details.width, 1280);
	assert.equal(details.height, 853);
	assert.equal(details.shown, true);
	assert.equal(details.caption, "Bhutan's flag");
	assert.deepEqual(doc.files, [details.asset]);
	const text = textOf(result);
	assert.match(text, /credited "Flag of Bhutan" by Drawn by X & Y, Public domain, via Wikimedia Commons/);
	assert.match(text, /in your workspace as assets\/Flag of Bhutan\.png \(1280×853 pixels/);

	assert.deepEqual(
		commons.requests.map((request) => request.url.hostname),
		["commons.wikimedia.org", "thumb.wikimedia.org"],
	);
	assert.equal(commons.requests[0]?.url.searchParams.get("titles"), "File:Flag of Bhutan.svg");
	assert.equal(commons.requests[0]?.url.searchParams.get("iiurlwidth"), "1280");
	assert.ok(commons.requests.every((request) => request.agent === "Mamilou/1.0 (self-hosted family assistant) bot"));

	// Run again, as after a crash: still one asset in the list.
	await show.execute(one("File:Flag of Bhutan.svg"), toolApi(doc), context);
	assert.deepEqual(doc.files, [details.asset]);

	// Without a workspace, the result names no path.
	const elsewhere = { files: [] as StoredFile[] };
	assert.doesNotMatch(
		textOf(await show.execute(one("Flag of Bhutan.svg"), toolApi(elsewhere, false), context)),
		/assets\//,
	);
});

test("with a contact, every request gives it in the User-Agent, which Wikimedia counts as identified", async () => {
	const commons = fakeCommons(FLAG);
	const { show } = tools(commons.fetch, true, "family@example.org");
	await show.execute(one("Flag of Bhutan.svg"), toolApi({ files: [] }), context);
	assert.deepEqual(
		commons.requests.map((request) => request.agent),
		Array(2).fill("Mamilou/1.0 (self-hosted family assistant; family@example.org) bot"),
	);
});

test("a picture saved for a document goes to assets/ without being shown, and only with a computer", async () => {
	const { save } = tools(fakeCommons(FLAG).fetch);
	assert.ok(save !== undefined);
	const doc = { files: [] as StoredFile[] };
	const result = await save.execute({ file: "File:Flag of Bhutan.svg" }, toolApi(doc), context);
	const details = result.details as AssetDetails;
	assert.equal(details.shown, false);
	assert.equal(details.asset.name, "Flag of Bhutan.png");
	assert.deepEqual(doc.files, [details.asset]);
	assert.match(
		textOf(result),
		/^Saved as assets\/Flag of Bhutan\.png in your workspace \(1280×853 pixels, 12 bytes\); .* credit it "Flag of Bhutan" by Drawn by X & Y, Public domain, via Wikimedia Commons \(https:\/\/commons\.wikimedia\.org\/wiki\/File:Flag_of_Bhutan\.svg\)\.$/,
	);
	assert.deepEqual(tools(fakeCommons(FLAG).fetch, false).names, [FIND_IMAGES_TOOL, SHOW_IMAGES_TOOL]);
});

test("an original narrower than the width asked for comes as it is, and a pointer to its history names no author", async () => {
	const commons = fakeCommons(
		{
			query: {
				pages: [
					{
						title: "File:Example.jpg",
						imageinfo: [
							{
								width: 172,
								height: 178,
								mime: "image/jpeg",
								thumburl: "https://upload.wikimedia.org/wikipedia/commons/a/a9/Example.jpg",
								thumbwidth: 1280,
								thumbheight: 1325,
								// What Commons gives for many files instead of an author: it names no one.
								extmetadata: { Artist: { value: "See File history below for details." } },
							},
						],
					},
				],
			},
		},
		() => new Response(JPEG),
	);
	const { show } = tools(commons.fetch);
	const doc = { files: [] as StoredFile[] };
	const [details] = shownIn(
		await show.execute(one("https://commons.wikimedia.org/wiki/File:Example.jpg"), toolApi(doc), context),
	);
	assert.ok(details !== undefined);
	assert.equal(details.asset.name, "Example.jpg");
	assert.equal(details.asset.type, "image/jpeg");
	assert.equal(details.width, 172);
	assert.equal(details.height, 178);
	assert.deepEqual(details.source, {
		site: "Wikimedia Commons",
		url: "https://commons.wikimedia.org/wiki/File:Example.jpg",
		title: "Example",
	});
});

test("a file Commons lacks, a picture off its hosts, a failed request or bytes that are no picture are refused", async () => {
	const page = (info: Record<string, unknown>) => ({ query: { pages: [{ title: "File:X.png", imageinfo: [info] }] } });
	const picture = { mime: "image/png", width: 10, height: 10, thumburl: `${THUMB}`, thumbwidth: 10, thumbheight: 10 };
	const refused = async (api: unknown, pattern: RegExp, response?: () => Response) => {
		const commons = fakeCommons(api, response);
		const doc = { files: [] as StoredFile[] };
		await assert.rejects(tools(commons.fetch).show.execute(one("X.png"), toolApi(doc), context), pattern);
		assert.deepEqual(doc.files, [], "nothing is listed");
		return commons.requests.map((request) => request.url.hostname);
	};

	await refused({ query: { pages: [{ title: "File:X.png", missing: true }] } }, /has no file named File:X\.png/);
	await refused(page({ ...picture, mime: "video/webm" }), /File:X\.png is not a picture/);
	assert.deepEqual(
		await refused(page({ ...picture, thumburl: "https://example.com/x.png" }), /off its own hosts/),
		["commons.wikimedia.org"],
		"an address elsewhere is never fetched",
	);
	await refused(page({ ...picture, thumburl: "http://upload.wikimedia.org/x.png" }), /off its own hosts/);
	await refused(page(picture), /did not come as a picture/, () => new Response("<svg onload=alert(1)>"));
	await refused(page(picture), /limiting requests/, () => new Response("", { status: 429 }));
	await refused({ error: { info: "Too many values" } }, /Wikimedia Commons: Too many values/);
});

test("pictures shown together keep their order and captions, and one that fails leaves the others shown", async () => {
	// Commons knows the flag and the bridge, not the third file.
	const commons = fakeCommons((url: URL) => {
		const title = url.searchParams.get("titles");
		if (title === "File:Nowhere.jpg") {
			return { query: { pages: [{ title, missing: true }] } };
		}
		const page = FLAG.query.pages[0];
		return { query: { pages: [{ ...page, title }] } };
	});
	const { show } = tools(commons.fetch, false);
	const doc = { files: [] as StoredFile[] };
	const result = await show.execute(
		{
			images: [
				{ file: "File:Flag of Bhutan.svg", caption: "The flag\nof Bhutan" },
				{ file: "File:Nowhere.jpg", caption: "Nowhere" },
				{ file: "File:Pont du Gard.svg", caption: "  " },
			],
		},
		toolApi(doc, false),
		context,
	);
	const pictures = shownIn(result);
	assert.deepEqual(
		pictures.map((picture) => [picture.source.url, picture.caption]),
		[
			["https://commons.wikimedia.org/wiki/File:Flag_of_Bhutan.svg", "The flag of Bhutan"],
			["https://commons.wikimedia.org/wiki/File:Pont_du_Gard.svg", undefined],
		],
		"in the order asked, the caption on one line, and none where nothing was left of it",
	);
	assert.ok(pictures.every((picture) => picture.shown));
	const text = textOf(result);
	assert.match(text, /^The 2 pictures are in the conversation/);
	assert.match(
		text,
		/These could not be shown, and the others are shown without them:\n2\. File:Nowhere\.jpg: .*has no file named/,
	);

	// None shown is a failure, which says why for each.
	await assert.rejects(
		show.execute({ images: [{ file: "File:Nowhere.jpg", caption: "Nowhere" }] }, toolApi(doc, false), context),
		/No picture could be shown:\n1\. File:Nowhere\.jpg: Wikimedia Commons has no file named File:Nowhere\.jpg/,
	);
});

test("a Stop ends the request under way, and no other picture is asked for", async () => {
	const stop = new AbortController();
	const asked: string[] = [];
	// Commons does not answer: only what ends the request does.
	const fetch = (input: string | URL | Request, init?: RequestInit) =>
		new Promise<Response>((_, reject) => {
			asked.push(new URL(String(input)).searchParams.get("titles") ?? "");
			init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
		});
	const { show } = tools(fetch as typeof globalThis.fetch);
	const images = ["File:A.jpg", "File:B.jpg", "File:C.jpg"].map((file) => ({ file, caption: "" }));
	const shown = show.execute({ images }, toolApi({ files: [] }), withAbortSignal(stop.signal, context));
	await delay(10);
	stop.abort(new Error("stopped"));
	await assert.rejects(Promise.race([shown, delay(3000, undefined, { ref: false })]), /stopped/);
	assert.deepEqual(asked, ["File:A.jpg"]);
});

test("a caption is kept on one line, without the characters that hide text, and cut to a tile's room", () => {
	assert.equal(cleanCaption(" The Alhambra\n\tat dusk "), "The Alhambra at dusk");
	assert.equal(
		cleanCaption("Safe\u202Etxt.exe\u200B\u{E0041}"),
		"Safetxt.exe",
		"no bidi override, zero-width space or tag character: they go, as from a note",
	);
	assert.equal(
		cleanCaption("👨\u200D👩\u200D👧 at the beach"),
		"👨\u200D👩\u200D👧 at the beach",
		"an emoji's joiner stays",
	);
	assert.equal(cleanCaption("\u200B \n"), undefined);
	const long = cleanCaption("word ".repeat(40)) ?? "";
	assert.equal(long.length, 120);
	assert.ok(long.endsWith("…"));
});

test("a file is named by its title, its bare name or its page on Commons, never by anything else", () => {
	assert.equal(fileTitle("File:Pont du Gard BLS.jpg"), "File:Pont du Gard BLS.jpg");
	assert.equal(fileTitle(" Pont_du_Gard_BLS.jpg "), "File:Pont du Gard BLS.jpg");
	assert.equal(fileTitle("Image:Pont du Gard BLS.jpg"), "File:Pont du Gard BLS.jpg");
	assert.equal(
		fileTitle("https://commons.wikimedia.org/wiki/File:Flag_of_Bhutan_%281949%E2%80%931956%29.svg"),
		"File:Flag of Bhutan (1949–1956).svg",
	);
	assert.throws(() => fileTitle(""), /Not a Commons file/);
	assert.throws(() => fileTitle("File:a|b.jpg"), /Not a Commons file/);
	assert.throws(() => fileTitle("https://commons.wikimedia.org/wiki/File:%E0%A4%A.jpg"), /Not a Commons file/);
	assert.throws(() => fileTitle(`File:${"x".repeat(260)}.jpg`), /Not a Commons file/);
});

test("the pictures' guidance says what Commons has, saving for documents only with a computer, and the tools have labels", async () => {
	const guide = String(await tools(fakeCommons({}).fetch).guide?.render({} as never, context));
	assert.match(guide, /find_images searches Wikimedia Commons/);
	assert.match(guide, /rarely of a mood or an idea/);
	assert.match(guide, /show the pictures of one thing in one call rather than one call each/);
	assert.match(
		guide,
		/To use a picture in a document or slides you make rather than to answer with it, save it with save_image/,
	);
	const computerless = String(await tools(fakeCommons({}).fetch, false).guide?.render({} as never, context));
	assert.doesNotMatch(computerless, /save_image/);
	assert.equal(toolLabel("en", "find_images"), "Searching for pictures");
	assert.equal(toolLabel("fr", "show_images"), "Affichage d’images");
	assert.equal(toolLabel("fr", "show_image"), "Affichage d’une image", "as older conversations called it");
	assert.equal(toolLabel("fr", "save_image"), "Enregistrement d’une image");
});
