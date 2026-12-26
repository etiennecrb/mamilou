import type { Hono } from "hono";
import { NotYours } from "../../extensions/conversations/conversations.ts";
import { FILE_MAX } from "../../extensions/conversations/files.ts";
import type { AddMode } from "../../extensions/library/library.ts";
import { isSha } from "../../shared/file-store.ts";
import { RefusedChip, UploadChip } from "../../ui/uploads.tsx";
import { fileResponse, previewResponse } from "../files.tsx";
import {
	type Context,
	type Env,
	FILE_NAME_FIELD_MAX,
	field,
	languageOf,
	type Me,
	me,
	onConversation,
	openOn,
	UPLOAD_PATH,
} from "../http.ts";

/** HTTP statuses of a refused upload, whose body is still the chip that says why. */
const REFUSED_STATUS = { too_large: 413, needs_computer: 415, too_long: 422 } as const;

/**
 * The entry of MODELS the message an upload is for would go out on, whose model must read the file: on a conversation's
 * page (`HX-Current-URL`), the conversation's own, else the draft's pick (`X-Model`, URL-encoded), else none, which is
 * `default`. The agent takes a name that is no entry for `default` too, as it does a conversation the person does not
 * read here: the message checks its files again on the entry it goes out on.
 */
async function uploadEntry(c: Context, my: Me): Promise<string | undefined> {
	const open = openOn(c);
	if (open !== undefined) {
		try {
			return (await my.model.of(open)).current;
		} catch (error) {
			if (error instanceof NotYours) {
				return undefined;
			}
			throw error;
		}
	}
	try {
		return decodeURIComponent(c.req.header("x-model") ?? "") || undefined;
	} catch {
		return undefined;
	}
}

/**
 * The files of a conversation: uploaded for its next message, downloaded, shown by the viewer, deleted, and added to
 * the family's library.
 */
export function fileRoutes(app: Hono<Env>): void {
	// A file for the message being written, alone in the request body (app/composer.js), so it is hashed into the store
	// as it arrives rather than held in memory; its name comes URL-encoded in a header. The answer is the composer's chip
	// for it: the file, or why it was refused, by the model its message would go out on (`uploadEntry`). The draft page
	// uploads here too: a file belongs to no conversation until its message is sent.
	app.post(UPLOAD_PATH, async (c) => {
		const language = languageOf(c);
		let name: string;
		try {
			name = decodeURIComponent(c.req.header("x-file-name") ?? "");
		} catch {
			return c.text("Bad file name", 400);
		}
		const body = c.req.raw.body;
		if (name === "" || body === null) {
			return c.text("Bad upload", 400);
		}
		const refused = async (reason: keyof typeof REFUSED_STATUS) =>
			c.html(
				await (<RefusedChip name={name} reason={reason} language={language} />).toString(),
				REFUSED_STATUS[reason],
			);
		if (Number(c.req.header("content-length") ?? 0) > FILE_MAX) {
			return refused("too_large");
		}
		const result = await c.get("agent").upload(body, name, await uploadEntry(c, me(c)));
		if (!result.ok) {
			return refused(result.reason);
		}
		return c.html(await (<UploadChip file={result.file} language={language} />).toString());
	});

	// A file a conversation lists, uploaded or made by the assistant. The name in the URL only tells apart those with the
	// same bytes.
	app.get(
		"/c/:id/files/:sha/:name",
		onConversation(async (c, conversation) => {
			const file = await me(c).file(conversation.id, c.req.param("sha") ?? "", c.req.param("name"));
			return file === undefined ? c.notFound() : fileResponse(c, file);
		}),
	);

	// A text file as the viewer shows it (Markdown, a table, JSON or plain text), rendered here as an answer is, from
	// at most PREVIEW_BYTES of it. Any other file has no preview. A page drawn before the name was in the URL has none.
	app.get(
		"/c/:id/previews/:sha/:name?",
		onConversation(async (c, conversation) => {
			const file = await me(c).file(conversation.id, c.req.param("sha") ?? "", c.req.param("name"));
			return file === undefined ? c.notFound() : previewResponse(c, file);
		}),
	);

	// One of a conversation's files added to the family library, from the panel: as a file of its own, or as a new
	// version of the library's file of that name. The stream sends the panel again.
	app.post(
		"/c/:id/library",
		onConversation(async (c, conversation) => {
			const family = await me(c).library.family();
			if (family === undefined || !c.get("agent").computer) {
				return c.notFound();
			}
			const form = await c.req.parseBody();
			const sha = field(form, "sha");
			const name = field(form, "name");
			const mode = field(form, "mode");
			if (
				!isSha(sha) ||
				name === "" ||
				name.length > FILE_NAME_FIELD_MAX ||
				(mode !== "version" && mode !== "separate")
			) {
				return c.text("Bad file", 400);
			}
			await me(c).library.add(family, conversation.id, sha, name, mode as AddMode, languageOf(c));
			return c.body(null, 204);
		}),
	);

	// One of the conversation's own files deleted, from its panel's menu, which asked first: the stream shows it gone.
	app.post(
		"/c/:id/files/delete",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody();
			const sha = field(form, "sha");
			const name = field(form, "name");
			if (!isSha(sha) || name === "") {
				return c.notFound();
			}
			return (await me(c).removeFile(conversation.id, sha, name)) ? c.body(null, 204) : c.notFound();
		}),
	);
}
