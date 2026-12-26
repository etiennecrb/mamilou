// One-shot requests to a model, beside any transcript: titles, tool labels, recaps, descriptions, tidied sentences and
// the guard's verdicts.

import {
	type Api,
	type AssistantMessage,
	clampThinkingLevel,
	contentText,
	type Model,
	type Models,
	type ThinkingLevel,
} from "@earendil-works/pi-ai";

/**
 * Where a one-shot request's answer goes to be counted, its usage and model in it (`charging.ts`). Called once per
 * answer, failed and aborted ones too; it returns at once and never throws, so counting never holds up or fails the
 * request.
 */
export type Charge = (message: AssistantMessage) => void;

/** An image a request carries, base64-encoded: a page or a photo, shrunk in the sandbox (`describing.ts`). */
export type RequestImage = { data: string; mimeType: string };

/**
 * The thinking level of a one-shot request: as little as `model` allows, so it answers within its few tokens and the
 * guard's timeout. `undefined`, which sends none, turns thinking off; a model that cannot turn it off, as recent
 * Claude, GPT-5 and Gemini 3 models, would otherwise think at its provider's default, so it gets its lowest level.
 */
function leastThinking(model: Model<Api>): ThinkingLevel | undefined {
	const level = clampThinkingLevel(model, "off");
	return level === "off" ? undefined : level;
}

/**
 * One plain completion beside the transcript, as the title and tool-label requests are: not a durable task, and
 * nothing stored but what the caller makes of the answer. Returns the answer's text; throws when the model returns
 * an error or the request is aborted, naming the request (`what`) when the model gave no message. `images` go after
 * the text, for a model that takes them. Every answer is counted with `charge`: each one-shot request goes through
 * here, so the family's usage misses none.
 */
export async function completeText(
	models: Models,
	model: Model<Api>,
	request: {
		systemPrompt: string;
		text: string;
		maxTokens: number;
		what: string;
		images?: readonly RequestImage[];
		charge: Charge;
	},
	signal: AbortSignal,
): Promise<string> {
	const images = request.images ?? [];
	const content =
		images.length === 0
			? request.text
			: [
					{ type: "text" as const, text: request.text },
					...images.map((image) => ({ type: "image" as const, data: image.data, mimeType: image.mimeType })),
				];
	const message = await models.completeSimple(
		model,
		{
			systemPrompt: request.systemPrompt,
			messages: [{ role: "user", content, timestamp: Date.now() }],
		},
		{ maxTokens: request.maxTokens, cacheRetention: "none", signal, reasoning: leastThinking(model) },
	);
	request.charge(message);
	if (message.stopReason === "error" || message.stopReason === "aborted") {
		throw new Error(message.errorMessage ?? `${request.what} ${message.stopReason}`);
	}
	return contentText(message.content, " ");
}
