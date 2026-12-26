// What the tests of the family's apps share: an agent over the faux Cliquet (`dev-apps.ts`), the people who talk to it,
// and the apps read from a service a test writes itself.
import assert from "node:assert/strict";
import type { CallToolResult } from "@earendil-works/pi-mcp";
import { context, openAgent } from "../src/agent/agent.ts";
import { devCliquet, fauxApps } from "../src/agent/dev-apps.ts";
import { familyApps } from "../src/extensions/cliquet-apps/apps.ts";
import { AppsDoc } from "../src/extensions/cliquet-apps/apps-model.ts";
import { appsPrompt } from "../src/extensions/cliquet-apps/apps-prompt.ts";
import { FAMILY_APPS } from "../src/extensions/cliquet-apps/apps-service.ts";
import { APPS_SERVICE } from "../src/i18n.ts";
import { APP_PAGE_TYPE } from "../src/shared/mcp-connection.ts";
import { mcpToolName } from "../src/shared/mcp-names.ts";

/** The owner, as every request is without Cloudflare Access. */
export const OWNER = "me@localhost";

/** Made-up people of the family, besides the owner. */
export const ZOE = "zoe@localhost";
export const LEO = "leo@localhost";

/** The agent with the faux Cliquet as the deployment's own, as the development server opens it. */
export const openApps = () => openAgent(undefined, undefined, undefined, devCliquet());

/** What the family's apps are made of (`apps.ts`). */
export type AppsDeps = Parameters<typeof familyApps>[0];

/** Conversations that are all alike, for the family's apps: `person`'s turn, in a shared one unless told otherwise. */
export const conversationsOf = (person: string, shared = true): Pick<AppsDeps, "conversationOf" | "turnPersonOf"> => ({
	conversationOf: async () => ({ owner: person, shared, scheduled: false }),
	turnPersonOf: async () => person,
});

/** The `apps` section, for the service as the app names it. */
export const promptOf = (kept: Parameters<typeof appsPrompt>[1], audience?: Parameters<typeof appsPrompt>[2]) =>
	appsPrompt(APPS_SERVICE, kept, audience);

/** A harness that keeps the apps' lists alone, in memory: none at first. */
export function listsOnly(): AppsDeps["harness"] {
	let kept: unknown;
	const harness = {
		snapshot: async () => kept,
		commit: async (change: (tx: unknown) => Promise<void>) => {
			const doc = structuredClone(kept ?? AppsDoc.definition.initial());
			await change({ doc: async () => doc });
			kept = doc;
		},
	};
	return harness as unknown as AppsDeps["harness"];
}

/**
 * The family's apps over the service `given` stands in for, alone: nothing kept yet, in a shared conversation of the
 * owner's, and no page of a screen stored, unless `given` says otherwise.
 */
export const appsOver = (given: Partial<AppsDeps> & Pick<AppsDeps, "service">) =>
	familyApps({
		harness: listsOnly(),
		context,
		serviceName: APPS_SERVICE,
		...conversationsOf(OWNER),
		now: () => 0,
		follow: async () => {},
		store: { put: async () => ({ sha: "0".repeat(64), size: 0 }), size: async () => undefined },
		...given,
	});

/** An app of the family's as the service lists it, with the roles whoever asks holds. */
export const listedApp = (app: string, roles: string[]) => ({
	...{ app, owner: "family", description: "", roles, groups: ["family-group"] },
});

/**
 * A stand-in for the family's apps service, which lists the apps `list` gives, or answers an error when it gives none,
 * and draws every screen; with the arguments of each call of `show_app` it got.
 */
export function screensOf(list: () => ReturnType<typeof listedApp>[] | undefined) {
	const shown: Record<string, unknown>[] = [];
	const direct = {
		call: async (name: string, args: Record<string, unknown>): Promise<CallToolResult> => {
			if (name !== "list_apps") {
				shown.push(args);
				return { content: [], structuredContent: {} };
			}
			const apps = list();
			return apps === undefined
				? { content: [{ type: "text", text: "Not now." }], isError: true }
				: { content: [], structuredContent: { apps } };
		},
		read: async (uri: string) => ({ contents: [{ uri, mimeType: APP_PAGE_TYPE, text: "<p>A screen.</p>" }] }),
		list: async () => [
			{ name: "show_app", inputSchema: { type: "object" as const }, _meta: { ui: { resourceUri: "ui://x/s.html" } } },
		],
	};
	return { service: () => ({ direct, tools: [] }), shown };
}

/** Person `email`'s login in Cliquet, their account made now if it was not. */
export async function loginOf(agent: Awaited<ReturnType<typeof openApps>>, email: string): Promise<string> {
	const me = agent.as(email);
	await me.apps.reached();
	const login = Object.entries(await me.apps.logins()).find(([, address]) => address === email)?.[0];
	assert.ok(login, `${email} has a login`);
	return login;
}

/** The name the model calls the family's apps service's tool `tool` by. */
export const family = (tool: string) => mcpToolName(FAMILY_APPS, tool);

/** A new version of the faux Cliquet: describe_app with new words, `added` listed, and `removed` gone. */
export function upgrade(options: { added?: string; removed?: string; listsAfterMs?: number }) {
	fauxApps.upgrade({
		...(options.listsAfterMs === undefined ? {} : { listsAfterMs: options.listsAfterMs }),
		tools: (tools) => [
			...tools
				.filter((tool) => tool.name !== options.removed)
				.map((tool) =>
					tool.name === "describe_app"
						? {
								...tool,
								description: "Describe one app, with every function when asked.",
								inputSchema: {
									...tool.inputSchema,
									properties: {
										...(tool.inputSchema.properties as object),
										detail: { type: "boolean", description: "Whether to give every function's arguments." },
									},
								},
							}
						: tool,
				),
			...(options.added === undefined
				? []
				: [
						{ name: options.added, description: "Give someone the family's account.", inputSchema: { type: "object" } },
					]),
		],
	});
}
