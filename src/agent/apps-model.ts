// The family's apps as the app keeps them and the interface reads them: the list Mamilou read from the family's
// apps service (`apps.ts`), the shares that wait, the apps hidden from Mamilou, and a call's name in the transcript.
// The interface reads this module, so it reaches no configuration.

import { defineDoc } from "@earendil-works/pi-durable";
import { type Language, t } from "../i18n.ts";
import { APP_DESCRIBE_TOOL, APP_SHOW_TOOL, APPS_LIST_TOOL, SHARE_ACCEPT_TOOL } from "./apps-service.ts";

/** The skill that makes an app, which brings the builder's tools into its conversation (`skills/creating-apps`). */
export const CREATING_APPS_SKILL = "creating-apps";

/**
 * One of the family's apps, as the service's list gave it: `app` as `owner/name`, its owner, its author's description,
 * the roles the family's account holds in it, its web page, why it cannot be used now, when it cannot, and whether the
 * account owns it (`own`), which only then may delete it.
 */
export type AppRow = {
	app: string;
	owner: string;
	description: string;
	roles: string[];
	page?: string;
	problem?: string;
	own?: true;
};

/** A share that waits for a person to accept it: only its app, its owner and the role it gives. */
export type WaitingShare = { app: string; owner: string; role: string };

/**
 * Where a screens' page read from the family's apps service is kept: its bytes in the file store, or its refusal for
 * loading code from elsewhere. One that could not be read is not kept, and is read again at the next screen.
 */
type RendererKept = { sha: string } | { refused: "outside" };

/**
 * What the app keeps of the family's apps:
 * - `apps` and `waiting`, the list as Mamilou last read it, in the service's order;
 * - `hidden`, the apps a person hid from Mamilou: out of the prompt and the Apps page's list, still in the service;
 * - `renderers`, each screens' page by its `ui://` address, read once and kept;
 * - `panels`, the service's panels' pages likewise (`PANELS`), apart, so a panel's never stands for the screens'.
 */
export type AppsData = {
	apps: AppRow[];
	waiting: WaitingShare[];
	hidden: string[];
	renderers?: Record<string, RendererKept>;
	panels?: Record<string, RendererKept>;
};

/** Changed when the list does, which is seldom: every change is stored whole. */
export const AppsDoc = defineDoc<AppsData>({
	kind: "app.apps",
	version: 1,
	scope: "session",
	initial: () => ({ apps: [], waiting: [], hidden: [] }),
	checkpointWhen: () => true,
});

/**
 * A message a screen of the family's apps sent for the person, a panel's "the file is in" say: the transcript shows it
 * as the app's, and the model reads it as the app's, never as the person's words. `call` is the chip's call, `by` the
 * person who used the screen.
 */
export const SCREEN_MESSAGE = "app.screenMessage";
export type ScreenMessageData = { call: string; app: string; text: string; by?: string };

/** The longest message a screen may send: a few lines. */
export const SCREEN_MESSAGE_MAX = 2_000;

/** A screen as a call names it: the app, the role, the view (the role's first when none is named) and its arguments. */
export type ScreenCall = {
	app: string;
	role?: string;
	view?: string;
	arguments?: Record<string, unknown>;
	/**
	 * For a panel's call (`PANELS`): its tool, its arguments, and its page and result as the call kept them, drawn as
	 * they were rather than laid out again; none for a call made before the app kept them.
	 */
	panel?: { tool: string; input: Record<string, unknown>; kept?: { page: string; result: Record<string, unknown> } };
	/**
	 * Whether the call is in a shared conversation, whose screens act limited to the family's group: the app says so from
	 * the conversation it is in, never a page.
	 */
	shared?: true;
};

/** The apps a person sees in the list and the prompt holds: every one but those hidden from Mamilou. */
export function shownApps(data: AppsData | undefined): AppRow[] {
	const hidden = new Set(data?.hidden ?? []);
	return (data?.apps ?? []).filter((row) => !hidden.has(row.app));
}

/** The owner of an app as the service names it, `owner/name`; `undefined` for a name alone. */
export function ownerPart(app: string): string | undefined {
	return app.includes("/") ? app.slice(0, app.indexOf("/")) : undefined;
}

/** The name of an app as the service names it, `owner/name`, without its owner; the whole of a name alone. */
export function namePart(app: string): string {
	return app.includes("/") ? app.slice(app.indexOf("/") + 1) : app;
}

/** An app's address on the Apps page. */
export function appPath(app: string): string {
	return `/apps/${encodeURIComponent(ownerPart(app) ?? "")}/${encodeURIComponent(namePart(app))}`;
}

/** What an app is called: its name without its owner, its dashes and underscores as spaces, starting with a capital. */
export function appName(app: string): string {
	const name = words(namePart(app));
	return name === "" ? app : name.charAt(0).toUpperCase() + name.slice(1);
}

/** A tool or screen's name as words: `add_item` is "add item". */
function words(name: string): string {
	return name.replace(/[-_]+/g, " ").trim();
}

/** `value` when it is an object, as a call's arguments are; otherwise `undefined`. */
export function objectOf(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

/** A string argument of a call, when it has one. */
export function stringArgument(args: unknown, key: string): string | undefined {
	const value = objectOf(args)?.[key];
	return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** The screen a `show_app` call's arguments name: its app, with its view, role and arguments when given. */
export function screenCallOf(args: unknown): ScreenCall | undefined {
	const given = objectOf(args);
	const inner = objectOf(given?.arguments);
	return typeof given?.app === "string"
		? {
				app: given.app,
				...(typeof given.view === "string" && given.view !== "" ? { view: given.view } : {}),
				...(typeof given.role === "string" ? { role: given.role } : {}),
				...(inner === undefined ? {} : { arguments: inner }),
			}
		: undefined;
}

/**
 * The step a call of the family's endpoint shows as, from its arguments: the app, then what was done, as "Shopping ·
 * opened"; a program the model ran over the app is the app alone. `undefined` for a call that names no app, which
 * keeps the connector's label.
 */
export function appCallLabel(tool: string, args: unknown, language: Language): string | undefined {
	if (tool === APPS_LIST_TOOL) {
		return t(language, "appsListed");
	}
	const app = stringArgument(args, "app");
	if (app === undefined) {
		return undefined;
	}
	const named = appName(app);
	if (tool === APP_SHOW_TOOL) {
		const view = stringArgument(args, "view");
		return view === undefined ? named : `${named} · ${words(view)}`;
	}
	if (tool === APP_DESCRIBE_TOOL) {
		return `${named} · ${t(language, "appOpened")}`;
	}
	return tool === SHARE_ACCEPT_TOOL ? `${named} · ${t(language, "appShareAccepted")}` : named;
}
