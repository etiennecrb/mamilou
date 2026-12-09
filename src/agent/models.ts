import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fireworksProvider } from "@earendil-works/pi-ai/providers/fireworks";
import { MODEL_THINKING_LEVELS, type ModelThinkingLevel } from "@earendil-works/pi-ai/providers/model-schema";
import { config } from "../config.ts";
import { devModelProvider } from "./dev-model.ts";

/** THINKING_LEVEL as one of pi-ai's levels. A typo stops the start instead of every answer thinking at the default. */
export function parseThinkingLevel(value: string): ModelThinkingLevel {
	const level = MODEL_THINKING_LEVELS.find((candidate) => candidate === value);
	if (level === undefined) {
		throw new Error(`THINKING_LEVEL must be one of ${MODEL_THINKING_LEVELS.join(", ")}, got "${value}"`);
	}
	return level;
}

/** Splits "provider/modelId" (the model ID may itself contain slashes). */
function parseModel(value: string): { provider: string; modelId: string } {
	const slash = value.indexOf("/");
	if (slash <= 0) {
		throw new Error(`Model must look like "provider/modelId", got "${value}"`);
	}
	return { provider: value.slice(0, slash), modelId: value.slice(slash + 1) };
}

/** Model `value`, "provider/modelId", in `models`; throws at startup on one the catalog does not have. */
export function namedModel(models: Models, value: string): Model<Api> {
	const ref = parseModel(value);
	const model = models.getModel(ref.provider, ref.modelId);
	if (model === undefined) {
		throw new Error(`Unknown model "${value}"`);
	}
	return model;
}

/**
 * The model catalog, and the configured model resolved in it: `ref` is what conversations store, `model` what the
 * one-shot requests (titles, tool labels) call.
 */
export function buildModels() {
	const models = createModels();
	// The provider reads FIREWORKS_API_KEY from the environment when a model is called.
	models.setProvider(fireworksProvider());
	const ref = parseModel(config.model);
	if (ref.provider === "faux") {
		models.setProvider(devModelProvider());
	}
	// Fail at startup on a typo in MODEL, rather than with "no answer" at the first message.
	const model = namedModel(models, config.model);
	return { models, model, ref };
}
