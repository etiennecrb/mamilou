// What every page is framed with: the sidebar's list, who the reader is, and their settings.

import type { ConversationId } from "@earendil-works/pi-durable";
import type { ChatSummary } from "../agent/chat-list.ts";
import type { ConnectorSetting } from "../agent/connectors.ts";
import { OwnModeError, type OwnToolMode } from "../agent/modes.ts";
import { nameOf, pictureOf } from "../agent/people.ts";
import { config } from "../config.ts";
import type { Viewer } from "../ui/settings.tsx";
import { ThreadList } from "../ui/sidebar.tsx";
import { assetVersion } from "./assets.ts";
import { type Context, draftProjectOn, languageOf, type Me, me, openOn, pathOn, projectOn, themeOf } from "./http.ts";

/** Where Access signs a person out of every application, to hand the device to someone else. */
const SIGN_OUT_PATH = "/cdn-cgi/access/logout";

/** What the sidebar marks as open. */
type Open = {
	conversation?: ConversationId;
	/** The project whose page is open, or the Projects page's row (`all`). */
	project?: number | "all";
	/** The project a draft page starts a conversation in (`ThreadList`). */
	projectIn?: number;
};

/** The sidebar's conversations (`conversations`, when the route listed them already), with what is `open` marked. */
export async function renderThreads(c: Context, open: Open = {}, conversations?: readonly ChatSummary[]) {
	const my = me(c);
	const language = languageOf(c);
	return (
		<ThreadList
			conversations={conversations ?? (await my.list(language, open.conversation))}
			active={open.conversation}
			projectOpen={open.project}
			projectIn={open.projectIn}
			notes={await my.notes.read()}
			language={language}
			timeZone={config.timeZone}
		/>
	).toString();
}

/** The answer to a thread action: the list again, for `#threads`, on the draft page too, which has no stream. */
export async function threadsResponse(c: Context) {
	const project = projectOn(c) ?? (pathOn(c) === "/projects" ? "all" : undefined);
	return c.html(await renderThreads(c, { conversation: openOn(c), project, projectIn: draftProjectOn(c) }));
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

/**
 * What a list page's frame shows the reader: the sidebar's conversations (`conversations`, when the route listed them
 * already), who they are, and their settings.
 */
export async function frameOf(c: Context, conversations?: readonly ChatSummary[]) {
	const agent = c.get("agent");
	const my = me(c);
	const language = languageOf(c);
	return {
		conversations: conversations ?? (await my.list(language)),
		viewer: await viewerOf(my),
		documents: agent.computer,
		apps: agent.appsOn(),
		language,
		theme: themeOf(c),
		timeZone: config.timeZone,
		assetVersion: assetVersion(),
	};
}
