// Dictation and read aloud's cloud voice (#55): the requests to the OpenAI-compatible endpoints the admin set
// (TRANSCRIPTION and SPEECH in the settings), each judged against the family's limits before it goes out and charged to
// whoever asked once it answers (`charging.ts`).
//
// The audio and the text only pass through: nothing here stores them, and a failure logs only the provider's host and
// what went wrong, never an answer's body, which may echo the text. The error thrown carries neither, since anything
// thrown out of a route is logged whole.

import type { Conversation, ConversationId } from "@earendil-works/pi-durable";

/**
 * What TRANSCRIPTION and SPEECH share: an OpenAI-compatible endpoint's base, its model, and its key when it takes one.
 */
type VoiceSetting = { baseUrl: string; model: string; keyVariable?: string; key?: string };

/** TRANSCRIPTION: dictation's speech-to-text (`voice.ts`), at its price per audio minute, in US dollars. */
export type TranscriptionSetting = VoiceSetting & { pricePerMinute: number };

/** SPEECH: read aloud's cloud voice (`voice.ts`), at its price per million characters, in US dollars. */
export type SpeechSetting = VoiceSetting & { voice: string; pricePerMillionCharacters: number };

/** The longest recording priced, in seconds: the page stops one at 5 minutes. */
const RECORDING_MAX_SECONDS = 300;

/** How long a transcription and a piece of speech may take. */
export const TRANSCRIPTION_TIMEOUT_MS = 60_000;
export const SPEECH_TIMEOUT_MS = 30_000;

/** The recordings dictation takes, by type, with the file name a provider infers their format from. */
const AUDIO_FILES = {
	"audio/webm": "audio.webm",
	"audio/mp4": "audio.mp4",
	"audio/ogg": "audio.ogg",
	"audio/mpeg": "audio.mp3",
	"audio/wav": "audio.wav",
} as const;

type AudioType = keyof typeof AUDIO_FILES;

/** A `Content-Type` as dictation takes it, its parameters (`;codecs=opus`) left out; `undefined` for any other. */
export function audioType(header: string | undefined): AudioType | undefined {
	const type = header?.split(";")[0]?.trim().toLowerCase() ?? "";
	return Object.hasOwn(AUDIO_FILES, type) ? (type as AudioType) : undefined;
}

/** A recording to transcribe: its bytes, its type, and its length as the page measured it, which nothing trusts. */
export type Recording = { bytes: Uint8Array<ArrayBuffer>; type: AudioType; seconds?: number };

/** What the provider made of a recording: its text, and its length in seconds when the provider says. */
type Transcript = { text: string; seconds?: number };

/** An answer that came whole but holds no text, or no audio: named so, in the log. */
const unreadable = () => Object.assign(new Error("unreadable answer"), { name: "UnreadableAnswer" });

/** A provider's request failed, or its answer was not one: only its host and why went to the log. */
export class VoiceFailed extends Error {}

/** The settings of the voices, and the `fetch` they go out with, which a test gives. */
export type Voices = {
	transcription: TranscriptionSetting | undefined;
	speech: SpeechSetting | undefined;
	fetch?: typeof fetch;
};

const isSeconds = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value) && value >= 0;

/**
 * Ask `setting`'s endpoint at `path`, and read its answer with `read`. Any failure, a refusal, a timeout or an answer
 * `read` cannot use, is logged as the host and its status or the error's name alone, and thrown as VoiceFailed.
 */
async function exchange<T>(
	kind: "transcription" | "speech",
	setting: TranscriptionSetting | SpeechSetting,
	path: string,
	request: { headers?: Record<string, string>; body: BodyInit; timeout: number },
	send: typeof fetch,
	read: (response: Response) => Promise<T>,
): Promise<T> {
	const host = new URL(setting.baseUrl).host;
	let status: number | undefined;
	try {
		const response = await send(`${setting.baseUrl}${path}`, {
			method: "POST",
			headers: { ...request.headers, ...(setting.key === undefined ? {} : { Authorization: `Bearer ${setting.key}` }) },
			body: request.body,
			// The key goes to the endpoint the admin set, and nowhere a redirect would send it.
			redirect: "error",
			signal: AbortSignal.timeout(request.timeout),
		});
		status = response.status;
		if (!response.ok) {
			await response.body?.cancel();
			throw new Error("refused");
		}
		return await read(response);
	} catch (error) {
		// Never the error itself, only its name: a parser's quotes the answer, which may be the text.
		const name = (error as Error).name;
		const why = status === undefined ? name : `HTTP ${status}${status < 300 ? `, ${name}` : ""}`;
		console.error(`${kind} at ${host} failed: ${why}`);
		throw new VoiceFailed(`${kind} at ${host} failed`);
	}
}

/**
 * The text of `recording`, trimmed, from `setting`'s endpoint: a multipart `model` and `file`, the file named for its
 * type. No language, which Whisper detects, and no `response_format`, which some models refuse beyond `json`.
 */
export async function transcribe(
	setting: TranscriptionSetting,
	recording: Recording,
	send: typeof fetch = fetch,
): Promise<Transcript> {
	const form = new FormData();
	form.append("model", setting.model);
	form.append("file", new Blob([recording.bytes], { type: recording.type }), AUDIO_FILES[recording.type]);
	const request = { body: form, timeout: TRANSCRIPTION_TIMEOUT_MS };
	return exchange("transcription", setting, "/audio/transcriptions", request, send, async (response) => {
		const answer = (await response.json()) as { text?: unknown; duration?: unknown; usage?: unknown };
		if (typeof answer?.text !== "string") {
			throw unreadable();
		}
		// OpenAI's `duration` or `usage.seconds`, or Mistral's `usage.prompt_audio_seconds`.
		const usage = (typeof answer.usage === "object" ? answer.usage : undefined) as
			| { seconds?: unknown; prompt_audio_seconds?: unknown }
			| null
			| undefined;
		const seconds = [answer.duration, usage?.seconds, usage?.prompt_audio_seconds].find(isSeconds);
		return { text: answer.text.trim(), ...(seconds === undefined ? {} : { seconds }) };
	});
}

/**
 * The audio of an answer that carries it as base64 in JSON, `{"audio_data": …}`, as Mistral's does. One with none, such
 * as an error some servers answer with 200, is no audio to play.
 */
function audioInJson(answer: unknown): Uint8Array<ArrayBuffer> {
	const data = (answer as { audio_data?: unknown } | null)?.audio_data;
	const audio = typeof data === "string" ? new Uint8Array(Buffer.from(data, "base64")) : new Uint8Array();
	if (audio.length === 0) {
		throw unreadable();
	}
	return audio;
}

/** `input` spoken by `setting`'s voice, as MP3: the answer's bytes, or the audio in its JSON (`audioInJson`). */
export async function speak(
	setting: SpeechSetting,
	input: string,
	send: typeof fetch = fetch,
): Promise<Uint8Array<ArrayBuffer>> {
	const body = JSON.stringify({ model: setting.model, voice: setting.voice, input, response_format: "mp3" });
	const request = { headers: { "Content-Type": "application/json" }, body, timeout: SPEECH_TIMEOUT_MS };
	return exchange("speech", setting, "/audio/speech", request, send, async (response) => {
		const type = response.headers.get("content-type") ?? "audio/mpeg";
		if (/^application\/json/i.test(type)) {
			return audioInJson(await response.json());
		}
		// An error some servers answer with 200, as text, is no audio to play.
		const audio = new Uint8Array(await response.arrayBuffer());
		if (audio.length === 0 || !/^(audio\/|application\/octet-stream)/i.test(type)) {
			throw unreadable();
		}
		return audio;
	});
}

/**
 * The seconds a recording is priced at: the provider's when it says, else the page's measure held to
 * [0, RECORDING_MAX_SECONDS], else that cap, for a page that sent none or nonsense.
 */
export function pricedSeconds(provider: number | undefined, page: number | undefined): number {
	if (isSeconds(provider)) {
		return provider;
	}
	return isSeconds(page) ? Math.min(page, RECORDING_MAX_SECONDS) : RECORDING_MAX_SECONDS;
}

/**
 * What a voice answered a person: the result, a limit `L` that refused it (`owner` when they are the owner), or a
 * failure.
 */
export type VoiceAnswer<T, L> =
	{ status: "done"; value: T } | { status: "refused"; limit: L; owner: boolean } | { status: "failed" };

/** What the voices need of the agent. */
type VoiceDeps<L> = {
	voices: Voices;
	/** The owner's address, whom a refusal points to the usage page. */
	owner: string;
	/** Conversation `id` when `person` reads it, else `undefined`, as if there were none. */
	conversation(id: ConversationId, person: string): Promise<Conversation | undefined>;
	/** The limit that refuses `person` a request now: in `conversation` as a message there, else this month's caps. */
	refusal(person: string, conversation: Conversation | undefined): Promise<L | undefined>;
	/** Record a request of `kind` on `model` that cost `cost`, paid by `person`, into `conversation`'s spend. */
	charge(
		kind: "transcription" | "speech",
		model: string,
		cost: number,
		person: string,
		conversation?: ConversationId,
	): void;
};

/**
 * Each person's voices (`agent.as`): `transcribe` and `speak`, each `undefined` while its setting is not. A request
 * asked from a conversation the person reads is judged and charged as a message there would be; from any other, or
 * none, against this month's caps alone.
 */
export function voices<L>(deps: VoiceDeps<L>) {
	const { transcription, speech } = deps.voices;
	const send = deps.voices.fetch ?? fetch;

	/** Make request `run` for `person`, from conversation `open`, once no limit refuses it, and charge what it cost. */
	async function paid<T>(
		person: string,
		open: ConversationId | undefined,
		kind: "transcription" | "speech",
		model: string,
		run: () => Promise<{ value: T; cost: number }>,
	): Promise<VoiceAnswer<T, L>> {
		const conversation = open === undefined ? undefined : await deps.conversation(open, person);
		const limit = await deps.refusal(person, conversation);
		if (limit !== undefined) {
			return { status: "refused", limit, owner: person === deps.owner };
		}
		let done: { value: T; cost: number };
		try {
			done = await run();
		} catch (error) {
			if (error instanceof VoiceFailed) {
				return { status: "failed" };
			}
			throw error;
		}
		deps.charge(kind, model, done.cost, person, conversation?.id);
		return { status: "done", value: done.value };
	}

	return (person: string) => ({
		/**
		 * The text of their recording, from conversation `open` or none, at TRANSCRIPTION's price per minute;
		 * `undefined` without TRANSCRIPTION.
		 */
		transcribe:
			transcription === undefined
				? undefined
				: (recording: Recording, open?: ConversationId): Promise<VoiceAnswer<string, L>> =>
						paid(person, open, "transcription", transcription.model, async () => {
							const { text, seconds } = await transcribe(transcription, recording, send);
							const minutes = pricedSeconds(seconds, recording.seconds) / 60;
							return { value: text, cost: minutes * transcription.pricePerMinute };
						}),
		/**
		 * `text` in SPEECH's voice, as MP3, from conversation `open` or none, at its price per million characters;
		 * `undefined` without SPEECH.
		 */
		speak:
			speech === undefined
				? undefined
				: (text: string, open?: ConversationId): Promise<VoiceAnswer<Uint8Array<ArrayBuffer>, L>> =>
						paid(person, open, "speech", speech.model, async () => ({
							value: await speak(speech, text, send),
							// Characters, as a provider counts them: an emoji is one, not its two UTF-16 halves.
							cost: ([...text].length / 1_000_000) * speech.pricePerMillionCharacters,
						})),
	});
}
