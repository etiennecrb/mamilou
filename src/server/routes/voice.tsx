import type { Hono } from "hono";
import { noticeKey } from "../../extensions/conversations/steps.ts";
import type { Limit } from "../../extensions/usage/usage-limits.ts";
import { type MessageKey, t } from "../../i18n.ts";
import { audioType, type VoiceAnswer } from "../../shared/voice.ts";
import { type Context, type Env, languageOf, me, openOn, sayWhy, TRANSCRIBE_PATH } from "../http.ts";

/**
 * Longest text the cloud voice reads in one request, in characters (code points): the page sends an answer in pieces
 * of about 1,000.
 */
const SPEECH_MAX = 4_000;

/**
 * The recording's length as the page measured it, in seconds, from `X-Recording-Seconds`, a plain decimal number such
 * as `3.2000000000000455`; `undefined` for nonsense, which an empty header (`Number("")` is 0) is too.
 */
function secondsOf(header: string | undefined): number | undefined {
	const value = header?.trim() ?? "";
	return value.length <= 32 && /^\d+(\.\d+)?$/.test(value) ? Number(value) : undefined;
}

/**
 * What a voice answered, as the page takes it: `done`'s response; a limit's refusal, 409 with the limit in
 * `Limit-Reached` and the words a message kept from the model has; or the provider's failure, 424 with `failed`'s
 * words. Not 502, though the provider is a gateway's upstream: Cloudflare puts its own page in place of an origin's 502
 * or 504, and the page takes 502 to 504 for a proxy answering in Mamilou's place.
 */
function answered<T>(
	c: Context,
	answer: VoiceAnswer<T, Limit>,
	failed: MessageKey,
	done: (value: T) => Response,
): Response {
	switch (answer.status) {
		case "done":
			return done(answer.value);
		case "refused":
			c.header("Limit-Reached", answer.limit);
			return sayWhy(c, t(languageOf(c), noticeKey(answer.limit, answer.owner)), 409);
		case "failed":
			return sayWhy(c, t(languageOf(c), failed), 424);
	}
}

/**
 * Dictation and read aloud's cloud voice (`voice.ts`), for the conversation open on the page, or none. Each is
 * not found while its setting is not. Nothing here keeps or logs the audio or the text.
 */
export function voiceRoutes(app: Hono<Env>): void {
	// A recording, as the body, of an audio type; its length as the page measured it in `X-Recording-Seconds`. Answers
	// its text, which the page puts in the composer for the person to check.
	app.post(TRANSCRIBE_PATH, async (c) => {
		const language = languageOf(c);
		const { transcribe } = me(c);
		if (transcribe === undefined) {
			return sayWhy(c, t(language, "voiceOff"), 404);
		}
		const type = audioType(c.req.header("content-type"));
		if (type === undefined) {
			return sayWhy(c, t(language, "voiceNotAudio"), 415);
		}
		const bytes = new Uint8Array(await c.req.arrayBuffer());
		if (bytes.length === 0) {
			return sayWhy(c, t(language, "voiceEmpty"), 400);
		}
		const seconds = secondsOf(c.req.header("x-recording-seconds"));
		const answer = await transcribe({ bytes, type, ...(seconds === undefined ? {} : { seconds }) }, openOn(c));
		return answered(c, answer, "voiceTranscribeFailed", (text) => c.text(text));
	});

	// `{"text": …}`, a piece of an answer: answers it spoken, as MP3.
	app.post("/speech", async (c) => {
		const language = languageOf(c);
		const { speak } = me(c);
		if (speak === undefined) {
			return sayWhy(c, t(language, "voiceOff"), 404);
		}
		const body: unknown = await c.req.json().catch(() => undefined);
		const text = (body as { text?: unknown } | undefined)?.text;
		if (typeof text !== "string" || text.trim() === "") {
			return sayWhy(c, t(language, "voiceSpeakEmpty"), 400);
		}
		if ([...text].length > SPEECH_MAX) {
			return sayWhy(c, t(language, "voiceSpeakTooLong"), 413);
		}
		const answer = await speak(text, openOn(c));
		return answered(c, answer, "voiceSpeakFailed", (audio) => c.body(audio, 200, { "Content-Type": "audio/mpeg" }));
	});
}
