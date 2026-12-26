// A conversation's page, or the draft's, and the chrome its stream sends again.

import type { ConversationId, ConversationView } from "@earendil-works/pi-durable";
import { config } from "../config.ts";
import type { PageView } from "../extensions/conversations/fork-model.ts";
import type { PanelContext } from "../extensions/library/librarian.ts";
import type { NoteVersions } from "../extensions/notes/note-model.ts";
import { editsIn, projectNote } from "../extensions/notes/notes.ts";
import { ComposerMenus } from "../ui/composer.tsx";
import {
	ConversationPage,
	menusOf,
	type Offers,
	type OpenConversation,
	ThreadActions,
	ThreadHeader,
} from "../ui/conversation-page.tsx";
import type { Authors } from "../ui/message.tsx";
import { frameOf, renderThreads } from "./frame.tsx";
import { type Context, languageOf, type Me, me, pageResponse } from "./http.ts";

/**
 * The page chrome outside the transcript. The list and the open conversation's title come from one listing, so a
 * stored title updates both.
 */
export async function renderChrome(
	c: Context,
	id: ConversationId,
): Promise<{ threads: string; title: string; actions: string }> {
	const language = languageOf(c);
	const conversations = await me(c).list(language, id);
	const open = conversations.find((chat) => chat.id === id);
	return {
		threads: await renderThreads(c, conversations),
		title: await (<ThreadHeader conversation={open} language={language} />).toString(),
		actions: await (<ThreadActions conversation={open} language={language} />).toString(),
	};
}

/** What the conversation `open` offers in its composer, or a new chat, which reads the library unless it is told not to. */
async function offersOf(c: Context, open?: { id: ConversationId; panel?: PanelContext }): Promise<Offers> {
	const my = me(c);
	if (open === undefined) {
		return {
			library: c.get("agent").computer ? true : undefined,
			connectors: await my.connectors.draft(),
			model: await my.model.draft(),
		};
	}
	return {
		library: open.panel?.library?.access,
		connectors: await my.connectors.conversation(open.id),
		model: await my.model.of(open.id),
	};
}

/** The composer's menus of conversation `id`, or of a new chat: what they offer may have changed since the page came. */
export async function renderMenus(c: Context, id?: ConversationId): Promise<string> {
	const open = id === undefined ? undefined : { id, panel: await me(c).library.context(id) };
	return (<ComposerMenus {...menusOf(id, await offersOf(c, open), languageOf(c))} />).toString();
}

/**
 * Who wrote what in a conversation, for its transcript: the reader, its owner, and everyone's names. Its owner is
 * read on its own, not from the listing, which leaves out a quiet run.
 */
export async function authorsOf(my: Me, id: ConversationId): Promise<Authors> {
	return { viewer: my.person, owner: await my.owner(id), people: await my.people() };
}

/** The versions of the notes a transcript's answers changed, which their chips' undo reads, as the reader sees them. */
export async function versionsOf(my: Me, entries: ConversationView["entries"]): Promise<NoteVersions> {
	const ids = [...editsIn(entries).keys()];
	return new Map(await Promise.all(ids.map(async (id) => [id, await my.notes.versions(id)] as const)));
}

/** Conversation `id` as its page shows it, from its committed state. */
async function openConversation(my: Me, id: ConversationId, view: PageView): Promise<OpenConversation> {
	return {
		id,
		view,
		panel: await my.library.context(id),
		authors: await authorsOf(my, id),
		versions: await versionsOf(my, view.entries),
		requests: await my.requestIds(id),
		spend: await my.conversationSpend(id),
	};
}

/**
 * A whole page: the draft when nothing is open, in a project when `project` names one, or an open conversation with
 * its committed state.
 */
export async function renderPage(c: Context, open?: { id: ConversationId; view: PageView }, project?: number) {
	const agent = c.get("agent");
	const my = me(c);
	const conversations = await my.list(languageOf(c), open?.id);
	const notes = await my.notes.read();
	const inProject = projectNote(notes, project);
	const shown = open === undefined ? undefined : await openConversation(my, open.id, open.view);
	return pageResponse(
		c,
		<ConversationPage
			{...(await frameOf(c, conversations))}
			open={shown}
			project={inProject === undefined ? undefined : { id: inProject.id, title: inProject.title }}
			offers={await offersOf(c, shown)}
			notes={notes}
			dictation={my.transcribe !== undefined}
			cloudVoice={my.speak !== undefined}
			labels={agent.toolLabels}
			mapsKey={config.googleMapsEmbedKey}
		/>,
	);
}
