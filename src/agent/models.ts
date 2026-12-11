import type { Api, AuthContext, Model, Models, Provider } from "@earendil-works/pi-ai";
import type { CreateModelsOptions } from "@earendil-works/pi-ai/models";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { MODEL_THINKING_LEVELS, type ModelThinkingLevel } from "@earendil-works/pi-ai/providers/model-schema";
import { config, type ModelsSetting } from "../config.ts";
import { devModelProvider } from "./dev-model.ts";

/** What a role runs: its MODELS entry, that entry's model in the catalog, and its thinking level. */
type RoleModel = { entry: string; model: Model<Api>; thinking: ModelThinkingLevel };

/**
 * The model of each role: `default` every conversation's, `guard` the judge of the calls on auto mode, `light` the
 * one-shot requests'.
 */
type Roles = Record<"default" | "guard" | "light", RoleModel>;

/** The model catalog, and the model of each role in it. */
export type BuiltModels = { models: Models; roles: Roles };

/** The provider of "provider/modelId" (the model ID may itself contain slashes). */
function providerOf(value: string): string {
	return value.slice(0, Math.max(value.indexOf("/"), 0));
}

/** MODELS entry `name`'s model in `models`; throws at startup on one the catalog does not have. */
function modelOf(models: Models, name: string, value: string): Model<Api> {
	const provider = providerOf(value);
	const model = provider === "" ? undefined : models.getModel(provider, value.slice(provider.length + 1));
	if (model === undefined) {
		throw new Error(`MODELS entry "${name}" names "${value}", which is no "provider/modelId" of the catalog`);
	}
	return model;
}

/** MODELS entry `name`'s thinking level, one of pi-ai's. A typo stops the start instead of thinking at the default. */
function thinkingOf(name: string, value: string): ModelThinkingLevel {
	const level = MODEL_THINKING_LEVELS.find((candidate) => candidate === value);
	if (level === undefined) {
		throw new Error(
			`MODELS entry "${name}" thinks at "${value}", which is none of ${MODEL_THINKING_LEVELS.join(", ")}`,
		);
	}
	return level;
}

/** Each role's model in `models`, from MODELS; throws on an entry the catalog does not have, or a wrong level. */
export function rolesOf(models: Models, setting: ModelsSetting): Roles {
	const resolved = new Map(
		Object.entries(setting.models).map(([entry, { model, thinking }]) => [
			entry,
			{ entry, model: modelOf(models, entry, model), thinking: thinkingOf(entry, thinking) },
		]),
	);
	const role = (name: string): RoleModel => {
		const found = resolved.get(name);
		if (found === undefined) {
			throw new Error(`MODELS names "${name}", which is not in "models"`);
		}
		return found;
	};
	return { default: role(setting.default), guard: role(setting.guard), light: role(setting.light) };
}

/** Whether `model` is the faux one: local development and tests. With the default's, the faux servers answer too. */
export function isFaux(model: Model<Api>): boolean {
	return model.provider === "faux";
}

/**
 * The catalog of every built-in provider, each reading its own key from the environment when a model is called, and
 * the model of each role in it, with the faux model when an entry names it. The faux guard allows nearly every call,
 * so it never judges a real model's conversations. Synchronous, so a mistake in MODELS stops the start, rather than
 * every answer; `checkKeys` checks the keys. `options` gives tests an environment of their own.
 */
export function buildModels(setting: ModelsSetting = config.models, options?: CreateModelsOptions): BuiltModels {
	const models = builtinModels(options);
	if (Object.values(setting.models).some((entry) => providerOf(entry.model) === "faux")) {
		models.setProvider(devModelProvider());
	}
	const roles = rolesOf(models, setting);
	if (isFaux(roles.guard.model) && !isFaux(roles.default.model)) {
		throw new Error(`MODELS "guard" names "${roles.guard.entry}", the faux model, which judges no real conversation`);
	}
	return { models, roles };
}

/**
 * Where `provider` looks for its key: the variables it reads, found by resolving it in an environment that has none
 * and records what is asked; else its key's name, such as "OpenAI (ChatGPT Plus/Pro)".
 */
async function whereKeyOf(provider: Provider): Promise<string> {
	const asked = new Set<string>();
	const recording: AuthContext = {
		env: async (name) => {
			asked.add(name);
			return undefined;
		},
		fileExists: async () => false,
	};
	try {
		await provider.auth.apiKey?.resolve({ ctx: recording, signal: AbortSignal.timeout(5_000) });
	} catch {
		// The names asked before it failed still say where the key goes.
	}
	return asked.size > 0
		? `it reads ${[...asked].join(", ")}`
		: `it needs its ${provider.auth.apiKey?.name ?? provider.auth.oauth?.name ?? provider.name}`;
}

/** How long a provider may take to resolve its key at start: an ambient one may run a command or read a file. */
const KEY_CHECK_TIMEOUT_MS = 10_000;

/**
 * Stops the start when the provider of a role's model has no key, naming the variables it reads, or fails to resolve
 * the one it has, such as an expired sign-in or a broken AWS profile, rather than every answer failing. Only the
 * providers the roles use, and never the faux one, which needs none. The resolved key itself is only compared with
 * nothing: never kept, logged nor quoted.
 */
export async function checkKeys({ models, roles }: BuiltModels): Promise<void> {
	const checked = new Set<string>(["faux"]);
	for (const { entry, model } of Object.values(roles)) {
		const provider = models.getProvider(model.provider);
		if (checked.has(model.provider) || provider === undefined) {
			continue;
		}
		checked.add(model.provider);
		let configured: boolean;
		try {
			configured =
				(await models.getAuth(model.provider, { signal: AbortSignal.timeout(KEY_CHECK_TIMEOUT_MS) })) !== undefined;
		} catch (error) {
			throw new Error(
				`MODELS entry "${entry}" runs on ${provider.name}, whose key could not be read: ${(error as Error).message}`,
			);
		}
		if (!configured) {
			throw new Error(
				`MODELS entry "${entry}" runs on ${provider.name}, which has no key: ${await whereKeyOf(provider)}`,
			);
		}
	}
}
