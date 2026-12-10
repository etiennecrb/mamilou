// What the app knows of the service that keeps the family's apps, Cliquet today (https://github.com/etiennecrb/cliquet):
// its one MCP server, the person's endpoint (`/me/mcp`), recognized by the tools it lists; which of its tools are the
// builder's, which only a conversation that is making an app is offered; and the modes its tools start in. The
// service is recognized by its tools and arguments, never by its name, which the interface and the prompt take from
// `APPS_SERVICE` (`i18n.ts`) alone, so that a new name changes no code. It is a catalog connector like any other
// (`catalog.ts`) until the owner marks it as the family's: then the apps (`apps.ts`) come with it. The MCP bridge
// (`mcp.ts`) and the frame's module (`public/app/screens.js`) know nothing of it: they are what any MCP server with
// screens needs.
//
// The family uses one account. The owner makes an API token in the service's console (`cliquet_…` for Cliquet) and
// types it for the entry, in the `Authorization` header as `Bearer …`: every member acts as that account.

import type { Mode } from "./catalog.ts";

/**
 * The person's tools, the same for everyone: list the apps, describe one, run a program over its functions, show one
 * of its views, and accept or decline a share. An app's own functions are called inside `execute`'s program.
 */
export const APPS_LIST_TOOL = "list_apps";
export const APP_DESCRIBE_TOOL = "describe_app";
export const APP_RUN_TOOL = "execute";
export const APP_SHOW_TOOL = "show_app";
export const SHARE_ACCEPT_TOOL = "accept_share";
/** The name `show_app` had in Cliquet's first version, which conversations from then still name in their transcript. */
export const LEGACY_SHOW_TOOL = "show";
/** The tool a drawn screen calls its app with, which the model is never offered. */
export const SCREEN_CALL_TOOL = "screen_call";
const ENDPOINT_TOOLS = [APPS_LIST_TOOL, APP_DESCRIBE_TOOL, APP_RUN_TOOL, APP_SHOW_TOOL, SHARE_ACCEPT_TOOL] as const;

/**
 * The builder's tools, which the endpoint lists only for an account that may build: `build_app` writes a draft, checks
 * it, previews it and publishes it, in one program (`builder.publish(…)`); `delete_app` deletes an app and its data.
 */
export const APP_BUILD_TOOL = "build_app";
export const APP_DELETE_TOOL = "delete_app";
/**
 * The tools that are the builder's, offered only in a conversation that is making an app (`bringsOf` in `agent.ts`),
 * with those that hand out access to the account, which are never offered at all.
 */
const BUILDER_TOOLS = new Set([
	"docs",
	APP_BUILD_TOOL,
	"preview_app",
	"preview_call",
	"ask_for_data_file",
	"upload_file",
	APP_DELETE_TOOL,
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

/** Whether the endpoint's tools let the account build apps: the service lists the builder's only for one that may. */
export function buildsApps(tools: readonly { name: string }[]): boolean {
	return tools.some((tool) => tool.name === APP_BUILD_TOOL);
}

/** Whether a server's tools are those of the service's endpoint, by the tools only it has. */
export function isAppsEndpoint(tools: readonly { name: string }[]): boolean {
	const has = new Set(tools.map((tool) => tool.name));
	return ENDPOINT_TOOLS.every((name) => has.has(name));
}

/**
 * The tools of the endpoint that go without a card, before the owner changes their mode:
 * - the person's: listing, describing, `execute` and `show_app` go, and so does asking for a file: the service checks
 *   every change against the app's rules and keeps every version, and the model uses an app to the end without a
 *   card. `execute` moves to the guard's auto mode once the guard judges such calls.
 * - the builder's that read its docs and write, check and publish a draft go: a new version of an app that holds data
 *   asks first all the same (`apps.ts`).
 *
 * Every other tool is Never: accepting or declining a share and deleting an app are a person's, on the Apps page; a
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

/** The mode tool `name` of the family's endpoint starts in, before the owner changes it. */
export function appsToolMode(name: string): Mode {
	return GOES.has(name) ? "always" : "never";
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
