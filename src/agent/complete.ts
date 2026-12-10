import { type Api, contentText, type Model, type Models } from "@earendil-works/pi-ai";

/** An image a request carries, base64-encoded: a page or a photo, shrunk in the sandbox (`describe.ts`). */
export type RequestImage = { data: string; mimeType: string };

/**
 * One plain completion beside the transcript, as the title and tool-label requests are: not a durable task, and
 * nothing stored but what the caller makes of the answer. Returns the answer's text; throws when the model returns
 * an error or the request is aborted, naming the request (`what`) when the model gave no message. `images` go after
 * the text, for a model that takes them.
 */
export async function completeText(
	models: Models,
	model: Model<Api>,
	request: { systemPrompt: string; text: string; maxTokens: number; what: string; images?: readonly RequestImage[] },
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
		{ maxTokens: request.maxTokens, cacheRetention: "none", signal },
	);
	if (message.stopReason === "error" || message.stopReason === "aborted") {
		throw new Error(message.errorMessage ?? `${request.what} ${message.stopReason}`);
	}
	return contentText(message.content, " ");
}
