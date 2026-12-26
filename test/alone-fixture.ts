// What the tests of an extension on its own share (`alone-….test.ts`): Pi Durable in memory, with that extension and
// nothing of the app, and a model that answers what the test says.
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
	createAssistantMessageEventStream,
	type JsonObject,
	type Provider,
	type ToolResultMessage,
} from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, type Extension, Harness, type HarnessOptions, type Storage } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";

/** `provider`, each of whose answers costs `dollars`. */
function priced(provider: Provider, dollars: number): Provider {
	return {
		...provider,
		streamSimple: (model, transcript, options) => {
			const answer = createAssistantMessageEventStream();
			void (async () => {
				for await (const event of provider.streamSimple(model, transcript, options)) {
					if (event.type === "done") {
						event.message.usage.cost.total = dollars;
					}
					answer.push(event);
				}
				answer.end();
			})();
			return answer;
		},
	};
}

/** Pi Durable with `extensions` alone, on memory, where each answer costs `cost` dollars, nothing unless given. */
export async function alone(
	extensions: readonly Extension[],
	{
		cost = 0,
		storage = new MemoryStorage(),
		...options
	}: Pick<HarnessOptions, "env" | "now" | "setTimer" | "conversationCreated"> & {
		cost?: number;
		/** What an earlier one stored, to go on from as after a restart. */
		storage?: Storage;
	} = {},
) {
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(priced(faux.provider, cost));
	const registry = createRegistry();
	for (const extension of extensions) {
		registry.install(extension);
	}
	const harness = await Harness.open(
		storage,
		{ models, registry, settings: { extensions: [...extensions] }, ...options },
		context,
	);
	const { provider, id: modelId } = faux.getModel();
	const root = await harness.root(context, { agent: { model: { provider, modelId } } });
	/** Send a message that `answers` answer, and wait for the last. */
	async function send(answers: Parameters<typeof faux.setResponses>[0]): Promise<void> {
		faux.setResponses(answers);
		await (await root.submit({ type: "input", content: "Please." }, context)).wait(context);
	}
	return {
		harness,
		/** Where an extension that installs others does it. */
		registry,
		storage,
		send,
		/** What the model says next, for a turn under way. */
		answers: (answers: Parameters<typeof faux.setResponses>[0]) => faux.setResponses(answers),
		/** The one conversation, whose agent has the extensions. */
		root,
		/** What the model reads of a message, its instructions included. */
		async ask(): Promise<string> {
			let read = "";
			await send([
				(transcript) => {
					read = JSON.stringify(transcript.messages);
					return fauxAssistantMessage("Done.");
				},
			]);
			return read;
		},
		/**
		 * A message the model answers with a call of `tool`: what the model read before it called, its instructions
		 * included, and the call's result.
		 */
		async call(tool: string, args: JsonObject): Promise<{ read: string; result: ToolResultMessage }> {
			let read = "";
			let result: ToolResultMessage | undefined;
			await send([
				(transcript) => {
					read = JSON.stringify(transcript.messages);
					return fauxAssistantMessage(fauxToolCall(tool, args), { stopReason: "toolUse" });
				},
				(transcript) => {
					result = transcript.messages.findLast((message) => message.role === "toolResult");
					return fauxAssistantMessage("Done.");
				},
			]);
			if (result === undefined) {
				throw new Error(`${tool} gave no result`);
			}
			return { read, result };
		},
		close: () => harness.close(context),
	};
}

/** The text of a tool's result. */
export const textOf = (result: Pick<ToolResultMessage, "content">) =>
	result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
