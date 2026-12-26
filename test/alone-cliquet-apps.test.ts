// The family's apps on Pi Durable, with none of the app: the prompt names the apps the service lists, a call reaches it
// as whom it acts as, and while it can't be reached the prompt says so. The service has another name here, and is made
// up.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Extension } from "@earendil-works/pi-durable";
import { familyApps } from "../src/extensions/cliquet-apps/apps.ts";
import { appsListing } from "../src/extensions/cliquet-apps/apps-listing.ts";
import { appsExtension } from "../src/extensions/cliquet-apps/apps-prompt.ts";
import { callerKey } from "../src/extensions/cliquet-apps/cliquet-accounts.ts";
import type { CliquetAppsNeeds } from "../src/extensions/cliquet-apps/cliquet-apps-needs.ts";
import type { McpConnection } from "../src/shared/mcp-connection.ts";
import { alone, textOf } from "./alone-fixture.ts";

const ANN = "ann@family";

/** A service made up here, which has one app of the family's, and the bearer each of its calls came with. */
function boxes() {
	const bearers: (string | undefined)[] = [];
	const connect = async (_url: string, headers: Record<string, string>): Promise<McpConnection> => ({
		listTools: async () =>
			["list_apps", "describe_app"].map((name) => ({ name, description: name, inputSchema: { type: "object" } })),
		callTool: async (name) => {
			bearers.push(headers.authorization ?? headers.Authorization);
			const app = {
				app: "family/seeds",
				owner: "family",
				description: "What to sow.",
				roles: ["member"],
				published: true,
			};
			return name === "list_apps"
				? { content: [], structuredContent: { apps: [app] } }
				: { content: [{ type: "text", text: "Sow in spring." }] };
		},
		close: async () => {},
	});
	return { bearers, connect };
}

test("the prompt names the family's apps, and a call from a shared conversation reaches those alone", async () => {
	const { bearers, connect } = boxes();
	const conversation = { owner: ANN, shared: true, scheduled: false };
	const needs: Pick<CliquetAppsNeeds, "serviceName" | "conversationOf" | "conversationIn" | "turnPersonOf"> = {
		serviceName: "Boxes",
		conversationOf: async () => conversation,
		conversationIn: async () => conversation,
		turnPersonOf: async () => ANN,
	};
	let installed: Parameters<Parameters<typeof appsListing>[0]["install"]>[0] | undefined;
	const app = await alone([appsExtension({ ...needs, installed: () => installed !== undefined })]);
	const apps = familyApps({
		...needs,
		harness: app.harness,
		context,
		now: () => 1,
		service: () => listing.service(),
		follow: () => listing.relist(),
		store: { put: async () => ({ sha: "", size: 0 }), size: async () => undefined },
	});
	const listing = appsListing({
		reach: {
			connection: (caller) => ({
				url: "http://boxes.internal/mcp",
				token: async () => (caller === undefined ? "the-familys" : callerKey(caller)),
				refused: async () => {},
			}),
			callerOf: apps.callerOf,
			connect,
		},
		hooks: () => apps.hooks(),
		installed: () => installed,
		install: (service) => {
			installed = service;
			app.registry.install(service.server.extension as Extension);
		},
	});

	const before = await app.ask();
	assert.match(before, /a service named Boxes, which cannot be reached right now/);
	assert.doesNotMatch(before, /seeds|Cliquet/);

	await listing.relist();
	await apps.refresh();
	assert.ok(installed);
	const { extension } = installed.server;
	await app.root.configure({ extensions: { add: [extension] } }, context);
	const { read, result } = await app.call("mcp__family_apps__describe_app", { app: "family/seeds" });
	assert.match(read, /The apps are kept in a service named Boxes/);
	assert.match(read, /- family\/seeds: What to sow\./);
	assert.doesNotMatch(read, /Cliquet/);
	assert.equal(textOf(result), "Sow in spring.");
	assert.equal(bearers.at(-1), `Bearer family ${ANN}`, "Ann's token for the family's apps alone, since it is shared");
	listing.stop();
	await installed.server.close();
	await app.close();
});
