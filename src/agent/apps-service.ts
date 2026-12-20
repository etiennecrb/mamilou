// What the app knows of the service that keeps the family's apps, Cliquet (https://github.com/etiennecrb/cliquet): the
// deployment's own, reached by its configuration (`CLIQUET_URL`), whose person's endpoint (`/me/mcp`) is the built-in
// connector `family-apps` (`connectors.ts`). Here is that connector's definition, which the catalog, the connector host,
// the connectors, the modes and the interface read, so that none of them tells the service apart by itself: its name,
// the modes its tools start in, the builder's tools, the companion and builder extensions, the panels, and which calls
// are named from their arguments. The service's name is `APPS_SERVICE` (`i18n.ts`) alone, so a new one changes no code.
// The MCP bridge (`mcp.ts`) and the frame's module (`public/app/screens.js`) know nothing of it: they are what any MCP
// server with screens needs. Who the service's calls act as, and with which token, is `cliquet-accounts.ts`'s.
//
// The interface reads this module, so it reaches no configuration.

import type { Mode } from "./catalog.ts";

/**
 * The family's apps' built-in connector: its id, which is its MCP server's name too, permanent since its tools' names
 * and the transcripts carry it. No catalog connector can take it: their ids have no hyphen.
 */
export const FAMILY_APPS = "family-apps";
/** The start of its tools' model-facing names: `mcpToolName` (`mcp.ts`) turns the server's `-` into `_`. */
const TOOLS_PREFIX = "mcp__family_apps__";
/** The prompt's section on the family's apps (`appsExtension` in `apps.ts`), which goes with the connector's switch. */
export const APPS_EXTENSION = "apps";
/**
 * The extension of the builder's tools, apart from the endpoint's (`McpPart`), which only a conversation that is
 * making an app has: the connector brings it there (`bringsOf` in `agent.ts`).
 */
export const APPS_BUILDER_EXTENSION = `mcp-${FAMILY_APPS}-builder`;

/** The service's tool that model-facing tool `name` calls, or `undefined` for a tool of anything else. */
function familyAppsTool(name: string): string | undefined {
	return name.startsWith(TOOLS_PREFIX) ? name.slice(TOOLS_PREFIX.length) : undefined;
}

/** The address of the person's endpoint of the Cliquet at `base`. */
export function endpointAddress(base: string): string {
	return `${base.replace(/\/+$/, "")}/me/mcp`;
}

/**
 * The person's tools, the same for everyone: list the apps, describe one, run a program over its functions, and show
 * one of its views. An app's own functions are called inside `execute`'s program.
 */
export const APPS_LIST_TOOL = "list_apps";
export const APP_DESCRIBE_TOOL = "describe_app";
export const APP_RUN_TOOL = "execute";
export const APP_SHOW_TOOL = "show_app";
/** The name `show_app` had in Cliquet's first version, which conversations from then still name in their transcript. */
export const LEGACY_SHOW_TOOL = "show";
/** The tool a drawn screen calls its app with, which the model is never offered. */
export const SCREEN_CALL_TOOL = "screen_call";

/**
 * The builder's tools, which the endpoint lists only for an account that may build: `build_app` writes a draft, checks
 * it, previews it and publishes it, in one program (`builder.publish(…)`); `delete_app` deletes an app and its data.
 */
export const APP_BUILD_TOOL = "build_app";
export const APP_DELETE_TOOL = "delete_app";
/**
 * The tools that hand out access to an account: sharing an app, making a token or a webhook. They are never the
 * model's, here or on any server the owner adds that lists them (`proposedMode` in `catalog.ts`).
 */
export const ACCESS_TOOLS: ReadonlySet<string> = new Set([
	"share_app",
	"revoke_share",
	"create_token",
	"issue_token",
	"list_tokens",
	"revoke_token",
	"create_webhook",
	"list_webhooks",
	"delete_webhook",
	"choose_login",
]);

/**
 * The builder's tools that work on one app's draft, named by their `app`: from a private conversation, one of the
 * family's apps goes as the family's account (`familyDraft` in `apps.ts`). Not `docs` or `preview_call`, which name no
 * app, nor deleting or handing out access.
 */
const DRAFT_TOOLS = new Set([APP_BUILD_TOOL, "preview_app", "ask_for_data_file", "upload_file"]);

/**
 * The tools that are the builder's, offered only in a conversation that is making an app (`bringsOf` in `agent.ts`),
 * with those that hand out access to the account, which are never offered at all.
 */
const BUILDER_TOOLS = new Set(["docs", ...DRAFT_TOOLS, "preview_call", APP_DELETE_TOOL, ...ACCESS_TOOLS]);

/**
 * The service's panels: tools whose screen is a panel of the service's own, kept with the call and drawn as it was, by
 * the one tool the panel calls, with the fields of its kept result that call must name again. Nothing else a
 * panel asks for goes: the upload panel sends the file the person chose to the draft their assistant asked it for, and
 * the file panel to the reference its call made. The service marks other tools for its screens alone, such as the
 * preview's or a token's, which no panel here reaches.
 */
export const PANELS: Readonly<Record<string, { calls: string; pinned: readonly string[] }>> = {
	ask_for_data_file: { calls: "upload_file", pinned: ["app", "path"] },
	ask_for_app_file: { calls: "upload_app_file", pinned: ["reference"] },
};

/** Whether tool `name` of the family's endpoint shows a panel (`PANELS`). */
export function isPanelTool(name: string): boolean {
	return Object.hasOwn(PANELS, name);
}

/** Whether tool `name` of the family's endpoint is the builder's, offered only once a conversation makes an app. */
export function isBuilderTool(name: string): boolean {
	return BUILDER_TOOLS.has(name);
}

/** Whether tool `name` of the family's endpoint works on one app's draft, named by its `app` (`DRAFT_TOOLS`). */
export function worksOnADraft(name: string): boolean {
	return DRAFT_TOOLS.has(name);
}

/** Whether the endpoint's tools let the account build apps: the service lists the builder's only for one that may. */
export function buildsApps(tools: readonly { name: string }[]): boolean {
	return tools.some((tool) => tool.name === APP_BUILD_TOOL);
}

/**
 * The tools of the endpoint that go without a card, before the owner changes their mode:
 * - the person's: listing, describing, `execute` and `show_app` go, and so does asking for a file: the service checks
 *   every change against the app's rules and keeps every version, and the model uses an app to the end without a
 *   card. `execute` moves to the guard's auto mode once the guard judges such calls.
 * - the builder's that read its docs and write, check and publish a draft go: a new version of an app that holds data
 *   asks first all the same (`apps.ts`).
 *
 * Every other tool is Never: deleting an app is a person's, on the Apps page, and no share waits for anyone here; a
 * screen's and a panel's relays are for those only; `preview_app` would tell the model the person sees a draft's view,
 * which the app draws nowhere; and nothing that shares an app, makes a token or a webhook is the model's, a new tool
 * the service adds included.
 */
const GOES = new Set([
	APPS_LIST_TOOL,
	APP_DESCRIBE_TOOL,
	APP_RUN_TOOL,
	APP_SHOW_TOOL,
	"ask_for_app_file",
	"docs",
	APP_BUILD_TOOL,
	"ask_for_data_file",
]);

/**
 * The mode model-facing tool `name` starts in when it is one of the family's apps service's, before the owner changes
 * it: the table's, Never for a tool it does not name. `undefined` for any other tool.
 */
export function familyAppsMode(name: string): Mode | undefined {
	const tool = familyAppsTool(name);
	if (tool === undefined) {
		return undefined;
	}
	return GOES.has(tool) ? "always" : "never";
}

/**
 * Whether a call of model-facing tool `name` is named from its arguments, the app then what was done
 * (`appCallLabel` in `apps-model.ts`): one of the family's apps service's that is not the builder's.
 */
export function namedByArguments(name: string): boolean {
	const tool = familyAppsTool(name);
	return tool !== undefined && !isBuilderTool(tool);
}

/** The longest remark the service keeps with a change (`MAX_REMARK` in Cliquet), counted in code points. */
export const REMARK_MAX = 200;

/** Where the service's guidance turns to the builder: the builder's instructions follow the endpoint's own. */
const BUILDER_GUIDANCE = /\n\s*\n(?=The person may also build apps here)/;

/**
 * The endpoint's guidance cut in two: what is about every app, and what is about the builder, which goes with its
 * tools. All of it is the endpoint's when the builder's part cannot be found.
 */
export function splitGuidance(guidance: string | undefined): { endpoint?: string; builder?: string } {
	if (guidance === undefined) {
		return {};
	}
	const at = BUILDER_GUIDANCE.exec(guidance);
	if (at === null) {
		return { endpoint: guidance };
	}
	return { endpoint: guidance.slice(0, at.index).trim(), builder: guidance.slice(at.index).trim() };
}
