// `read` of an image in the sandbox. The app decodes no image: a phone photo takes several hundred MB to decode, more
// than the deployment's Machine has to spare. `read` gets an image as a copy Pillow makes in the sandbox, upright and
// within the size models take, which Pi Durable's `read` then sends as it is.

import { type Context, withoutAbortSignal } from "@earendil-works/chord/context";
import type { ToolExecutionApi, ToolExecutionResult, ToolPark, ToolRegistration } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { DEFAULT_IMAGE_LIMITS } from "@earendil-works/pi-durable/tools";
import { fileType, isInlineImage } from "./files.ts";

/**
 * Turns the image at argv[1] upright, shrinks it into a box of argv[3] by argv[4] pixels, flattens it on white and saves
 * it to argv[2] as a JPEG at the quality models are sent: within every model's limits, whatever it was. `draft` lets a
 * JPEG decode at 1/2, 1/4 or 1/8 of its size when that still covers the box. The 65,536 greys of a scanner's PNG are
 * brought down to 256 first: a conversion alone would make all but the darkest white. Prints the upright size before
 * and after.
 */
const SHRINK_SCRIPT = `
import sys
from PIL import Image, ImageOps
source, target, width, height = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
with Image.open(source) as image:
    before = image.size if image.getexif().get(0x0112, 1) < 5 else image.size[::-1]
    image.draft(None, (width, height))
    image = ImageOps.exif_transpose(image)
image.thumbnail((width, height))
if image.mode.startswith("I;16"):
    image = image.point(lambda grey: grey * (1 / 257)).convert("L")
if image.mode != "RGB":
    image = image.convert("RGBA")
    flat = Image.new("RGB", image.size, "white")
    flat.paste(image, mask=image.getchannel("A"))
    image = flat
image.save(target, "JPEG", quality=80)
print(f"{before[0]}x{before[1]} {image.width}x{image.height}")
`;

/**
 * `read` of an image, given the copy Pillow makes of it in the conversation's own temporary directory, with a note to
 * map coordinates back to the original when it was shrunk. Any other file is read as it is.
 */
export async function readImageCopy(
	read: ToolRegistration,
	args: unknown,
	api: ToolExecutionApi,
	context: Context,
): Promise<ToolExecutionResult | ToolPark> {
	const { env } = api;
	const { path: asked } = args as { path?: unknown };
	if (env === undefined || typeof asked !== "string") {
		return read.execute(args, api, context);
	}
	const source = await imageAt(env, asked, context);
	if (source === undefined) {
		return read.execute(args, api, context);
	}
	const temp = await env.createTempDir("image-", context);
	if (!temp.ok) {
		throw temp.error;
	}
	try {
		const copy = `${temp.value}/image.jpg`;
		const { from, to } = await shrink(env, { asked, source, target: copy }, context);
		const result = await read.execute({ ...(args as object), path: copy }, api, context);
		// A park goes back as it is: a wrapper never changes one.
		if (result.kind !== undefined || (from.width === to.width && from.height === to.height)) {
			return result;
		}
		const scale = (from.width / to.width).toFixed(2);
		const note = `Resized from ${from.width}x${from.height} to ${to.width}x${to.height}. Multiply coordinates by ${scale} to map them to the original.`;
		return {
			...result,
			diagnostics: [...(result.diagnostics ?? []), { severity: "info", code: "image", message: note }],
		};
	} finally {
		// After a Stop too, whose signal would refuse it.
		await env.remove(temp.value, { recursive: true, force: true }, withoutAbortSignal(context));
	}
}

type Size = { width: number; height: number };

/**
 * Saves the image at `source`, which the model asked for as `asked`, to `target` by `SHRINK_SCRIPT`: its size before
 * and after.
 */
async function shrink(
	env: ExecutionEnv,
	{ asked, source, target }: { asked: string; source: string; target: string },
	context: Context,
): Promise<{ from: Size; to: Size }> {
	const { maxWidth, maxHeight } = DEFAULT_IMAGE_LIMITS;
	let stdout = "";
	let stderr = "";
	const ran = await env.exec(
		["python3", "-I", "-c", SHRINK_SCRIPT, source, target, String(maxWidth), String(maxHeight)],
		{
			timeout: 60,
			onOutput: (text, _context, info) => {
				if (info.stream === "stdout") {
					stdout += text;
				} else {
					stderr = (stderr + text).slice(-2000);
				}
			},
		},
		context,
	);
	if (!ran.ok) {
		throw ran.error;
	}
	const printed = /^(\d+)x(\d+) (\d+)x(\d+)$/m.exec(stdout);
	if (ran.value.exitCode !== 0 || printed === null) {
		const reason = stderr.trim().split("\n").at(-1) ?? "";
		throw new Error(`Cannot read ${asked} as an image${reason === "" ? "" : `: ${reason}`}`);
	}
	const [width = 0, height = 0, toWidth = 0, toHeight = 0] = printed.slice(1).map(Number);
	return { from: { width, height }, to: { width: toWidth, height: toHeight } };
}

/**
 * Where the image that `path` names is, when its first bytes say it is one models take; `read` reports a file it cannot
 * open. Looked for under that very name, which `ls` may have shown, then as Pi Durable's `read` does (its
 * `tools/path-utils.js`, which it does not export), so that whatever `read` would send is shrunk: with an `@` before
 * the path dropped and odd spaces made plain, then as macOS spells its screenshots, with a narrow space before AM or
 * PM, accents apart from their letters, or a curly apostrophe.
 */
async function imageAt(env: ExecutionEnv, path: string, context: Context): Promise<string | undefined> {
	const plain = path.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ").replace(/^@/, "");
	const named = await env.absolutePath(path, context);
	const absolute = await env.absolutePath(plain, context);
	if (!named.ok || !absolute.ok) {
		return undefined;
	}
	const asked = absolute.value;
	const spellings = new Set([
		named.value,
		asked,
		asked.replace(/ (AM|PM)\./gi, "\u202f$1."),
		asked.normalize("NFD"),
		asked.replaceAll("'", "’"),
		asked.normalize("NFD").replaceAll("'", "’"),
	]);
	for (const spelling of spellings) {
		const opened = await env.openBinaryReader(spelling, {}, context);
		if (!opened.ok) {
			continue;
		}
		try {
			const head = await opened.value.read(0, 16, context);
			return head.ok && isInlineImage(fileType(head.value, spelling)) ? spelling : undefined;
		} finally {
			await opened.value.close(context);
		}
	}
	return undefined;
}
