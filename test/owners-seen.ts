// What everyone finds of the connectors, the apps and the modes in a database, through the app: what the pages read, and
// what becomes of each call the model makes. Run on the database of `test/owners.sql` by the app at 1a7ce37, it gave
// `test/owners-seen.json`; the test runs it on the app as it is.
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { contentText, type Provider } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { openAgent } from "../src/agent/agent.ts";
import { devModelProvider } from "../src/agent/dev-model.ts";
import { type BuiltModels, entriesOf } from "../src/shared/models.ts";
import { withoutContext } from "../src/shared/text.ts";
import { until } from "./until.ts";

type Agent = Awaited<ReturnType<typeof openAgent>>;

export const [ALEX, SAM, NOA] = ["alex@localhost", "sam@localhost", "noa@localhost"];

/** The conversations of the database, by what they are, with who writes in them. */
export const CONVERSATIONS = {
	/** Alex's, where two of the family's tools are allowed and Maps is on; its branch, and two versions of it. */
	allowed: [1, ALEX],
	branch: [69, ALEX],
	version: [83, ALEX],
	anew: [103, ALEX],
	/** Sam's, with one of their own connector's tools allowed. */
	sams: [122, SAM],
	/** Noa's, where an app was made, and its branch. */
	made: [156, NOA],
	madeBranch: [184, NOA],
	/** Alex's, shared with the family. */
	shared: [198, ALEX],
	/** Of a person who left since, who had allowed a tool in it: shared with the family, it is Alex's now. */
	left: [634, ALEX],
} as const satisfies Record<string, readonly [number, string]>;

/** Models that call the tool a message names, `call <tool> <arguments>`, and keep what each request was given. */
export function callingWhatIsAsked() {
	const dev = devModelProvider();
	const requests: unknown[] = [];
	let calls = 0;
	const provider: Provider = {
		...dev,
		streamSimple: (model, transcript, options) => {
			const last = transcript.messages.findLast((message) => message.role !== "system");
			const asked = last?.role === "user" ? withoutContext(contentText(last.content)) : "";
			const call = /(?:^|: )call (\S+) (\{.*\})$/s.exec(asked);
			if (call === null && last?.role !== "toolResult") {
				return dev.streamSimple(model, transcript, options);
			}
			requests.push(
				transcript.messages.filter(({ role }) => role === "system").map(({ timestamp: _when, ...given }) => given),
			);
			const answer =
				call === null
					? fauxAssistantMessage("Done.")
					: fauxAssistantMessage(fauxToolCall(call[1] ?? "", JSON.parse(call[2] ?? "{}"), { id: `seen-${++calls}` }), {
							stopReason: "toolUse",
						});
			const message = { ...answer, api: model.api, provider: model.provider, model: model.id };
			const stream = createAssistantMessageEventStream();
			stream.push({ type: "start", partial: message });
			stream.push({ type: "done", reason: call === null ? "stop" : "toolUse", message });
			stream.end(message);
			return stream;
		},
	};
	const models = createModels();
	models.setProvider(provider);
	const only = { model: "faux/faux-1", thinking: "low" } as const;
	const built: BuiltModels = {
		models,
		...entriesOf(models, { models: { only }, default: "only", guard: "only", light: "only" }),
	};
	return { built, requests, last: () => `seen-${calls}` };
}

/** A connector, and why it is not available, which older versions did not say. */
type Row = { connector: { id: string; builtIn: boolean }; problem?: unknown; unset?: unknown };
/** A connector's row, one of the app's own by its id: the pages have its name and its sentence, not the app. */
const named = <T extends Row>({ connector, problem: _problem, unset: _unset, ...rest }: T) => ({
	connector: connector.builtIn ? connector.id : connector,
	...rest,
});

/**
 * What the pages show `person` of the connectors, of their tools' modes, of the conversations they read and of the
 * reviews `reviews`.
 */
export async function shownTo(agent: Agent, person: string, reviews: readonly string[]) {
	const me = agent.as(person);
	const refused = (error: unknown) => String(error);
	const page = await me.catalog?.page();
	return {
		settings: (await me.connectors.settings()).map(named),
		draft: (await me.connectors.draft()).map(named),
		modes: Object.fromEntries(
			await Promise.all(
				["familywords", "keywords", "signedwords"].map(async (id) => [
					id,
					await me.connectors.modes(id).catch(refused),
				]),
			),
		),
		conversations: Object.fromEntries(
			await Promise.all(
				Object.entries(CONVERSATIONS).map(async ([name, [id]]) => [
					name,
					await me.connectors
						.conversation(id as ConversationId)
						.then((switches) => switches.map(({ connector, on }) => `${connector.id} ${on ? "on" : "off"}`), refused),
				]),
			),
		),
		page: page && { ...page, builtIn: page.builtIn.map(named) },
		reviews: await Promise.all(reviews.map((id) => me.catalog?.review(id))),
	};
}

const [family, theirs, signed] = ["mcp__familywords__", "mcp__keywords__", "mcp__signedwords__"];
const word = { word: "cat" };
const card = { to: "Noa", message: "hi" };
/** A call of each kind of tool: a search's, the three connectors', the app's own, the family's apps' and the map's. */
export const CALLS = {
	tool_search: { query: "word lookup save postcard" },
	[`${family}lookup_word`]: word,
	[`${family}save_word`]: word,
	[`${family}send_postcard`]: card,
	[`${theirs}lookup_word`]: word,
	[`${theirs}save_word`]: word,
	[`${theirs}send_postcard`]: card,
	[`${signed}lookup_word`]: word,
	[`${signed}send_postcard`]: card,
	note_edit: { note: "Family", append: "- eggs" },
	mcp__family_apps__execute: { app: "family/shopping", code: "shopping.list()" },
	mcp__family_apps__build_app: { app: "noa/diary", code: "builder.check()" },
	show_map: { places: ["Lyon"] },
};

/** What the call of `tool` gave in each conversation: its result, or that it waits on its card. */
export async function called(
	agent: Agent,
	calling: ReturnType<typeof callingWhatIsAsked>,
	calls: Readonly<Record<string, object>> = CALLS,
) {
	const given: Record<string, Record<string, string>> = {};
	let sent = 0;
	for (const [name, [id, person]] of Object.entries(CONVERSATIONS)) {
		const me = agent.as(person);
		const outcomes: Record<string, string> = {};
		given[name] = outcomes;
		for (const [tool, args] of Object.entries(calls)) {
			const conversation = await me.get(id as ConversationId);
			assert.ok(conversation);
			const before = calling.last();
			await me.send(
				conversation,
				{ text: `call ${tool} ${JSON.stringify(args)}`, files: [] },
				`seen-${name}-${++sent}`,
				"en",
			);
			await until(async () => {
				const chat = (await me.list("en", id as ConversationId)).find((one) => one.id === id);
				return calling.last() !== before && (chat?.running !== true || chat.waiting === true);
			}, `${tool} in ${name}`);
			const { items } = await conversation.entries({ order: "descending" }, 20, undefined, context);
			const result = items
				.flatMap((entry) => entry.model ?? [])
				.find((message) => message.role === "toolResult" && message.toolCallId === calling.last());
			outcomes[tool] = result?.role === "toolResult" ? contentText(result.content) : "asks";
		}
	}
	return given;
}
