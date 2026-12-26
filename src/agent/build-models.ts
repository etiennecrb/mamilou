// The models the app runs on: every provider's, and the faux one of `dev-model.ts` when MODELS names it.

import type { CreateModelsOptions } from "@earendil-works/pi-ai/models";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { config, type ModelsSetting } from "../config.ts";
import { type BuiltModels, entriesOf, isFaux, providerOf } from "../shared/models.ts";
import { devModelProvider } from "./dev-model.ts";

/**
 * The catalog of every built-in provider, each reading its own key from the environment when a model is called, and
 * every MODELS entry in it, with the faux model under each `faux/<id>` an entry names. Any entry may answer a
 * conversation, and the faux guard allows nearly every call, so it is refused beside any real entry. Synchronous, so a
 * mistake in MODELS stops the start, rather than every answer; `checkKeys` checks the keys. `options` gives tests an
 * environment of their own.
 */
export function buildModels(setting: ModelsSetting = config.models, options?: CreateModelsOptions): BuiltModels {
	const models = builtinModels(options);
	const faux = Object.values(setting.models)
		.filter((entry) => providerOf(entry.model) === "faux")
		.map((entry) => entry.model.slice("faux/".length));
	if (faux.length > 0) {
		models.setProvider(devModelProvider([...new Set(faux)]));
	}
	const resolved = entriesOf(models, setting);
	const { guard } = resolved.roles;
	if (isFaux(guard.model) && [...resolved.entries.values()].some((entry) => !isFaux(entry.model))) {
		throw new Error(`MODELS "guard" names "${guard.entry}", the faux model, which judges no real conversation`);
	}
	return { models, ...resolved };
}
