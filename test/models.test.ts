// Model selection: the catalog of every built-in provider, MODELS's entries in it, and the keys their providers need.
import "./instance.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AuthContext } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { buildModels } from "../src/agent/build-models.ts";
import type { ModelsSetting } from "../src/config.ts";
import { checkKeys, entryOf, isFaux } from "../src/shared/models.ts";

/** An environment of the test's own: these variables, and no file. Never the process's, which may hold real keys. */
function environment(variables: Record<string, string> = {}): AuthContext {
	return { env: async (name) => variables[name], fileExists: async () => false };
}

/** The first model the pinned catalog lists for `provider`, as "provider/modelId". */
function anyModelOf(provider: string): string {
	const model = builtinModels({ authContext: environment() }).getModels(provider)[0];
	assert.ok(model, `the catalog lists ${provider}'s models`);
	return `${provider}/${model.id}`;
}

const FIREWORKS = "fireworks/accounts/fireworks/routers/deepseek-flash-latest";

/** MODELS with `models` as entries, each thinking at max unless it says, and roles as given or `default`. */
function setting(
	models: Record<string, string | { model: string; thinking: string }>,
	roles: Partial<Pick<ModelsSetting, "default" | "guard" | "light">> = {},
): ModelsSetting {
	const entries = Object.fromEntries(
		Object.entries(models).map(([name, entry]) => [
			name,
			typeof entry === "string" ? { model: entry, thinking: "max" } : entry,
		]),
	);
	const main = roles.default ?? Object.keys(models)[0] ?? "";
	return { models: entries, default: main, guard: roles.guard ?? main, light: roles.light ?? main };
}

test("every built-in provider's models are in the catalog, and each role gets its entry's model and level", () => {
	const anthropic = anyModelOf("anthropic");
	const openai = anyModelOf("openai");
	const { roles } = buildModels(
		setting(
			{
				cheap: { model: FIREWORKS, thinking: "low" },
				precise: { model: anthropic, thinking: "high" },
				frontier: openai,
			},
			{ default: "precise", guard: "frontier", light: "cheap" },
		),
		{ authContext: environment() },
	);
	assert.equal(`${roles.default.model.provider}/${roles.default.model.id}`, anthropic);
	assert.equal(roles.default.thinking, "high");
	assert.equal(roles.default.entry, "precise");
	assert.equal(`${roles.guard.model.provider}/${roles.guard.model.id}`, openai);
	assert.equal(roles.guard.thinking, "max");
	assert.equal(`${roles.light.model.provider}/${roles.light.model.id}`, FIREWORKS);
	assert.equal(isFaux(roles.default.model), false);
});

test("an entry whose model is not in the catalog stops the start, even one no role uses", () => {
	for (const model of ["anthropic/no-such-model", "anthropic", "/no-provider", "nowhere/model"]) {
		assert.throws(
			() => buildModels(setting({ main: FIREWORKS, spare: model }), { authContext: environment() }),
			new RegExp(`MODELS entry "spare" names "${model}", which is no "provider/modelId" of the catalog`),
			model,
		);
	}
});

test("every entry resolves, and a conversation on an entry MODELS lacks, or on none, runs the default", () => {
	const anthropic = anyModelOf("anthropic");
	const built = buildModels(
		setting(
			{ cheap: { model: FIREWORKS, thinking: "low" }, precise: { model: anthropic, thinking: "high" } },
			{ default: "precise" },
		),
		{ authContext: environment() },
	);
	assert.deepEqual([...built.entries.keys()], ["cheap", "precise"]);
	const cheap = entryOf(built, "cheap");
	assert.equal(`${cheap.model.provider}/${cheap.model.id}`, FIREWORKS);
	assert.equal(cheap.thinking, "low");
	assert.equal(entryOf(built, "precise"), built.roles.default);
	assert.equal(entryOf(built, undefined).entry, "precise");
	assert.equal(entryOf(built, "removed").entry, "precise");
	assert.equal(entryOf(built, "toString").entry, "precise");
});

test("each faux model an entry names answers under its own ID, which its answer says", async () => {
	const built = buildModels(setting({ quick: "faux/faux-1", deep: { model: "faux/faux-2", thinking: "off" } }));
	for (const id of ["faux-1", "faux-2"]) {
		const model = built.models.getModel("faux", id);
		assert.ok(model, `faux/${id} is in the catalog`);
		const answer = await built.models.completeSimple(
			model,
			{ messages: [{ role: "user", content: "hello", timestamp: 0 }] },
			{ signal: AbortSignal.timeout(5_000) },
		);
		const text = answer.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
		assert.match(text, new RegExp(`This is the \\*\\*development model\\*\\* ${id} talking`));
	}
	// Without MODELS, one faux entry.
	assert.deepEqual([...buildModels().entries.keys()], ["faux"]);
});

test("an entry's thinking that is not one of pi-ai's levels stops the start", () => {
	for (const thinking of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
		const { roles } = buildModels(setting({ main: { model: FIREWORKS, thinking } }), { authContext: environment() });
		assert.equal(roles.default.thinking, thinking);
	}
	for (const thinking of ["", "MAX", "maximum", " high"]) {
		assert.throws(
			() => buildModels(setting({ main: { model: FIREWORKS, thinking } }), { authContext: environment() }),
			/MODELS entry "main" thinks at ".*", which is none of off, minimal, low, medium, high, xhigh, max/,
			thinking,
		);
	}
});

test("an entry may name the faux model, but the faux guard never judges a real model's conversations", () => {
	const { roles } = buildModels(setting({ main: "faux/faux-1" }));
	assert.equal(isFaux(roles.default.model), true);
	assert.equal(roles.guard.model.id, "faux-1");
	const mixed = buildModels(
		setting({ main: "faux/faux-1", judge: FIREWORKS, cheap: "faux/faux-1" }, { guard: "judge" }),
		{
			authContext: environment(),
		},
	);
	assert.equal(isFaux(mixed.roles.guard.model), false);
	const light = buildModels(setting({ main: FIREWORKS, cheap: "faux/faux-1" }, { light: "cheap" }), {
		authContext: environment(),
	});
	assert.equal(isFaux(light.roles.light.model), true);
	// Its default stays real, which alone keeps the faux servers away from every conversation (`openAgent`).
	assert.equal(isFaux(light.roles.default.model), false);
	assert.throws(
		() => buildModels(setting({ main: FIREWORKS, judge: "faux/faux-1" }, { guard: "judge" })),
		/MODELS "guard" names "judge", the faux model, which judges no real conversation/,
	);
	// Nor the conversations of a real entry beside a faux default, since a person may pick it.
	assert.throws(
		() => buildModels(setting({ main: "faux/faux-1", deep: FIREWORKS }), { authContext: environment() }),
		/MODELS "guard" names "main", the faux model, which judges no real conversation/,
	);
});

test("a provider an entry uses without a key stops the start, naming the variable it reads", async () => {
	const anthropic = anyModelOf("anthropic");
	const models = setting({ main: anthropic, spare: anyModelOf("openai") });
	await assert.rejects(
		checkKeys(buildModels(models, { authContext: environment() })),
		/MODELS entry "main" runs on Anthropic, which has no key: it reads .*ANTHROPIC_API_KEY/,
	);
	// An entry no role uses needs its key too: a person may pick it for a conversation.
	await assert.rejects(
		checkKeys(buildModels(models, { authContext: environment({ ANTHROPIC_API_KEY: "test-key" }) })),
		/MODELS entry "spare" runs on OpenAI, which has no key: it reads .*OPENAI_API_KEY/,
	);
	await checkKeys(
		buildModels(models, { authContext: environment({ ANTHROPIC_API_KEY: "test-key", OPENAI_API_KEY: "test-key" }) }),
	);
	await assert.rejects(
		checkKeys(
			buildModels(setting({ main: anthropic, cheap: FIREWORKS }, { light: "cheap" }), {
				authContext: environment({ ANTHROPIC_API_KEY: "test-key" }),
			}),
		),
		/MODELS entry "cheap" runs on Fireworks, which has no key: it reads FIREWORKS_API_KEY$/,
	);
	// A provider that reads no variable is named by its sign-in.
	await assert.rejects(
		checkKeys(buildModels(setting({ main: anyModelOf("openai-codex") }), { authContext: environment() })),
		/which has no key: it needs its OpenAI \(ChatGPT Plus\/Pro\)$/,
	);
	// A key that cannot be read is not a missing one: the error says why.
	const broken: AuthContext = {
		env: async () => {
			throw new Error("the keychain is locked");
		},
		fileExists: async () => false,
	};
	await assert.rejects(
		checkKeys(buildModels(setting({ main: anthropic }), { authContext: broken })),
		/MODELS entry "main" runs on Anthropic, whose key could not be read: .*the keychain is locked/,
	);
	// The faux model needs none.
	await checkKeys(buildModels(setting({ main: "faux/faux-1" }), { authContext: environment() }));
});
