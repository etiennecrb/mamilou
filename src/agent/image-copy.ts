// `read` of an image in the sandbox. The app decodes no image: a phone photo takes several hundred MB to decode, more
// than the deployment's Machine has to spare. `read` gets an image as a copy Pillow makes in the sandbox, upright and
// within the size models take, which Pi Durable's `read` then sends as it is.

import type { Context } from "@earendil-works/chord/context";
import type { ToolExecutionApi, ToolExecutionResult, ToolPark, ToolRegistration } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { DEFAULT_IMAGE_LIMITS } from "@earendil-works/pi-durable/tools";
import { fileType, isInlineImage } from "./files.ts";

/**
 * Turns the image at argv[1] upright, shrinks it into a box of argv[3] by argv[4] pixels, flattens it on white and saves
 * it to argv[2] as a JPEG at the quality models are sent: within every model's limits, whatever it was. `draft` lets a
 * JPEG decode at 1/2, 1/4 or 1/8 of its size when that still covers the box. Prints the upright size before and after.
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
	const env = api.env;
	const path = (args as { path?: unknown }).path;
	if (env === undefined || typeof path !== "string" || !(await isImage(env, path, context))) {
		return read.execute(args, api, context);
	}
	const temp = await env.createTempFile({ prefix: "image-", suffix: ".jpg" }, context);
	if (!temp.ok) {
		throw temp.error;
	}
	try {
		const { maxWidth, maxHeight } = DEFAULT_IMAGE_LIMITS;
		let stdout = "";
		let stderr = "";
		const ran = await env.exec(
			["python3", "-I", "-c", SHRINK_SCRIPT, path, temp.value, String(maxWidth), String(maxHeight)],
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
		const sizes = /^(\d+)x(\d+) (\d+)x(\d+)$/m.exec(stdout);
		if (ran.value.exitCode !== 0 || sizes === null) {
			const reason = stderr.trim().split("\n").at(-1) ?? "";
			throw new Error(`Cannot read ${path} as an image${reason === "" ? "" : `: ${reason}`}`);
		}
		const result = await read.execute({ ...(args as object), path: temp.value }, api, context);
		const [, fromWidth, fromHeight, toWidth, toHeight] = sizes;
		// A park goes back as it is: a wrapper never changes one.
		if (result.kind !== undefined || (fromWidth === toWidth && fromHeight === toHeight)) {
			return result;
		}
		const scale = (Number(fromWidth) / Number(toWidth)).toFixed(2);
		const note = `Resized from ${fromWidth}x${fromHeight} to ${toWidth}x${toHeight}. Multiply coordinates by ${scale} to map them to the original.`;
		return {
			...result,
			diagnostics: [...(result.diagnostics ?? []), { severity: "info", code: "image", message: note }],
		};
	} finally {
		await env.remove(temp.value, { force: true }, context);
	}
}

/** Whether a workspace file is an image models take, as its first bytes say; `read` reports one it cannot open. */
async function isImage(env: ExecutionEnv, path: string, context: Context): Promise<boolean> {
	const opened = await env.openBinaryReader(path, {}, context);
	if (!opened.ok) {
		return false;
	}
	try {
		const head = await opened.value.read(0, 16, context);
		return head.ok && isInlineImage(fileType(head.value, path));
	} finally {
		await opened.value.close(context);
	}
}
