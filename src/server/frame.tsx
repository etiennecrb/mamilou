// What every page is framed with: the sidebar's list, who the reader is, and their settings; and what one outside the
// shell is drawn with.

import { config } from "../config.ts";
import { OwnModeError, type OwnToolMode } from "../extensions/approvals/modes.ts";
import type { ConnectorSetting } from "../extensions/connectors/connector-model.ts";
import type { ChatSummary } from "../extensions/conversations/chat-list.ts";
import { nameOf, pictureOf } from "../extensions/people/people.ts";
import type { BareFrame } from "../ui/bare-page.tsx";
import type { Viewer } from "../ui/settings.tsx";
import type { Frame } from "../ui/shell.tsx";
import { ThreadList } from "../ui/sidebar.tsx";
import { assetVersion } from "./assets.ts";
import { type Context, languageOf, type Me, me, openOn, themeOf } from "./http.ts";

/** Where Access signs a person out of every application, to hand the device to someone else. */
const SIGN_OUT_PATH = "/cdn-cgi/access/logout";

/**
 * The sidebar's conversations (`conversations`, when the route listed them already), the same on every page: each marks
 * what it shows itself (app/sidebar.js).
 */
export async function renderThreads(c: Context, conversations?: readonly ChatSummary[]) {
	const my = me(c);
	const language = languageOf(c);
	return (
		<ThreadList
			conversations={conversations ?? (await my.list(language))}
			notes={await my.notes.read()}
			language={language}
			timeZone={config.timeZone}
		/>
	).toString();
}

/** The answer to a thread action: the list again, for `#threads`, which shows it before the page's stream does. */
export async function threadsResponse(c: Context) {
	return c.html(await renderThreads(c, await me(c).list(languageOf(c), openOn(c))));
}

/**
 * The tools of each connector each person's among `settings` that `my` person connected, with their own modes, by
 * connector: what Settings offers them to make stricter. One the catalog no longer has as each person's is left out.
 */
export async function ownModesOf(my: Me, settings: readonly ConnectorSetting[]) {
	const modes: Record<string, readonly OwnToolMode[]> = {};
	await Promise.all(
		settings
			.filter(({ personal }) => personal?.connected !== undefined)
			.map(async ({ connector }) => {
				try {
					modes[connector.id] = await my.connectors.modes(connector.id);
				} catch (error) {
					if (!(error instanceof OwnModeError)) {
						throw error;
					}
				}
			}),
	);
	return modes;
}

/** Who is signed in, for the sidebar's foot and Settings, with Access's sign-out behind Access. */
export async function viewerOf(my: Me): Promise<Viewer> {
	const people = await my.people();
	const connectors = await my.connectors.settings();
	return {
		email: my.person,
		name: nameOf(people, my.person),
		picture: pictureOf(people, my.person),
		signOut: config.signIn.mode === "access" ? SIGN_OUT_PATH : undefined,
		pushKey: my.push.key,
		connectors,
		modes: await ownModesOf(my, connectors),
		owner: my.catalog !== undefined,
		spend: await my.spend(),
	};
}

/** What a page outside the shell is drawn with. */
export const bareFrameOf = (c: Context): BareFrame => ({
	language: languageOf(c),
	theme: themeOf(c),
	assetVersion: assetVersion(),
});

/** What a page is framed with, for the reader: `conversations` when the route listed them already. */
export async function frameOf(c: Context, conversations?: readonly ChatSummary[]): Promise<Frame> {
	const agent = c.get("agent");
	const my = me(c);
	const language = languageOf(c);
	return {
		kept: c.req.header("App-Shell") === "kept",
		conversations: conversations ?? (await my.list(language)),
		viewer: await viewerOf(my),
		documents: agent.computer,
		apps: agent.appsOn(),
		timeZone: config.timeZone,
		...bareFrameOf(c),
	};
}
