// A conversation's page, or the draft's, and the chrome its stream sends again.

import type { ConversationId, ConversationView } from "@earendil-works/pi-durable";
import type { PageView } from "../agent/fork-model.ts";
import type { NoteVersions } from "../agent/note-model.ts";
import { editsIn, projectNote } from "../agent/notes.ts";
import { config } from "../config.ts";
import { Page, ThreadActions, ThreadHeader } from "../ui/conversation-page.tsx";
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
		threads: await renderThreads(c, { conversation: id }, conversations),
		title: await (<ThreadHeader conversation={open} language={language} />).toString(),
		actions: await (<ThreadActions conversation={open} language={language} />).toString(),
	};
}

/**
 * Who wrote what in a conversation, for its transcript: the reader, its owner, and everyone's names. Its owner is
 * read on its own, not from the listing, which leaves out a quiet run; a draft is the reader's.
 */
export async function authorsOf(my: Me, id: ConversationId | undefined): Promise<Authors> {
	return {
		viewer: my.person,
		owner: id === undefined ? my.person : await my.owner(id),
		people: await my.people(),
	};
}

/** The versions of the notes a transcript's answers changed, which their chips' undo reads, as the reader sees them. */
export async function versionsOf(my: Me, entries: ConversationView["entries"]): Promise<NoteVersions> {
	const ids = [...editsIn(entries).keys()];
	return new Map(await Promise.all(ids.map(async (id) => [id, await my.notes.versions(id)] as const)));
}

/** What only an open conversation's page has: its committed state and what is drawn beside it. */
async function openProps(my: Me, id: ConversationId, view: PageView) {
	return {
		active: id,
		view,
		panel: await my.library.context(id),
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
	return pageResponse(
		c,
		<Page
			{...(await frameOf(c, conversations))}
			{...(open === undefined ? {} : await openProps(my, open.id, open.view))}
			notes={notes}
			authors={await authorsOf(my, open?.id)}
			connectors={open === undefined ? await my.connectors.draft() : await my.connectors.conversation(open.id)}
			model={open === undefined ? await my.model.draft() : await my.model.of(open.id)}
			dictation={my.transcribe !== undefined}
			cloudVoice={my.speak !== undefined}
			draft={{
				project: inProject === undefined ? undefined : { id: inProject.id, title: inProject.title },
				library: agent.computer,
			}}
			labels={agent.toolLabels}
			mapsKey={config.googleMapsEmbedKey}
		/>,
	);
}
