// The dev model (`dev-model.ts`) with some answers of the test's own, for the rounds it never makes, such as a call
// held for approval beside one that runs.
import { type AssistantMessage, contentText, type Provider } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { devModelProvider } from "../src/agent/dev-model.ts";
import { type BuiltModels, entriesOf } from "../src/shared/models.ts";
import { withoutContext } from "../src/shared/text.ts";

/** An answer of the test's own; a promise holds it back until the test gives it, or its request is aborted. */
type Scripted = AssistantMessage | Promise<AssistantMessage>;

/** What a provider ends an answer with once `signal` aborts, as when the app closes, which waits for it. */
export function abortedBy(signal: AbortSignal | undefined): Promise<AssistantMessage> {
	return new Promise((resolve) => {
		const end = () => resolve(fauxAssistantMessage("", { stopReason: "aborted", errorMessage: "Request was aborted" }));
		if (signal?.aborted === true) {
			end();
		}
		signal?.addEventListener("abort", end, { once: true });
	});
}

/**
 * The models for `openAgent`: a message is answered first with what `answers` holds under its text (after its writer's
 * name in a shared conversation, as the model reads it), all at once, and the next requests of its turn with the rest
 * when that is a list; then by the dev model, which answers every other message and request. `heard` is told each request's
 * instructions, the title's and the recaps' included, and the last text it was given.
 */
export function scriptedModels(
	answers: Readonly<Record<string, Scripted | readonly Scripted[]>>,
	heard: (instructions: string, text: string) => void = () => {},
): BuiltModels {
	const dev = devModelProvider();
	const left = new Map(Object.entries(answers).map(([text, given]) => [text, [given].flat()]));
	const begun = new Set<string>();
	const scripted: Provider = {
		...dev,
		streamSimple: (model, transcript, options) => {
			const [first] = transcript.messages;
			// The app may change its instructions after a message: they follow it.
			const last = transcript.messages.findLast((message) => message.role !== "system");
			const message = transcript.messages.findLast(({ role }) => role === "user");
			const asked = message?.role === "user" ? contentText(message.content) : "";
			const said = withoutContext(asked);
			heard(first?.role === "system" ? contentText(first.content) : "", said);
			// Only a message has a <context> block before it: the request for its conversation's title does not.
			const goesOn = said !== asked && (last === message || begun.has(said));
			const answer = goesOn ? left.get(said)?.shift() : undefined;
			if (answer === undefined) {
				return dev.streamSimple(model, transcript, options);
			}
			begun.add(said);
			const stream = createAssistantMessageEventStream();
			void (async () => {
				const given = await Promise.race([abortedBy(options?.signal), answer]);
				const message = { ...given, api: model.api, provider: model.provider, model: model.id };
				const { stopReason } = message;
				stream.push({ type: "start", partial: message });
				stream.push(
					stopReason === "error" || stopReason === "aborted"
						? { type: "error", reason: stopReason, error: message }
						: { type: "done", reason: stopReason === "toolUse" ? "toolUse" : "stop", message },
				);
				stream.end(message);
			})();
			return stream;
		},
	};
	const models = createModels();
	models.setProvider(scripted);
	const only = { model: "faux/faux-1", thinking: "low" } as const;
	return { models, ...entriesOf(models, { models: { only }, default: "only", guard: "only", light: "only" }) };
}
