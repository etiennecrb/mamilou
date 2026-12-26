import type { Hono } from "hono";
import { context } from "../../agent/agent.ts";
import { withAsked } from "../../agent/open-cards.ts";
import type { ChatSummary } from "../../extensions/conversations/chat-list.ts";
import { THREAD_CHANGES } from "../../extensions/conversations/threads.ts";
import { viewState, wholeView } from "../../extensions/conversations/transcript.ts";
import { SpendWarning } from "../../ui/composer.tsx";
import { authorsOf, renderChrome, renderMenus, renderPage, versionsOf } from "../conversation-page.tsx";
import { renderThreads, threadsResponse } from "../frame.tsx";
import {
	type Env,
	field,
	goTo,
	languageOf,
	MAX_MESSAGE,
	me,
	onConversation,
	openOn,
	pageId,
	wholeNumber,
} from "../http.ts";
import { onAny, streamConversation, streamSnapshots } from "../stream.ts";

/**
 * A conversation's page and its stream, and what its owner and its composer's menu change of it: its title, its
 * project, who reads it, its model, its connectors. What is said in it is in `messages.tsx` and `cards.tsx`, and its
 * files in `files.tsx`.
 */
export function conversationRoutes(app: Hono<Env>): void {
	// The home page is a new chat: it exists as a page before it exists as a record, so an unused new chat leaves nothing
	// in the sidebar, and reopening the app starts another one.
	app.get("/", (c) => renderPage(c));

	// The draft's stream, whichever project it starts in: the conversations that go on meanwhile, and what its composer
	// offers.
	app.post("/new/stream", (c) => {
		const { subscribeConnectors, subscribeThreads } = c.get("agent");
		return streamSnapshots(c, "a new chat", {
			render: async () => ({ sidebar: await renderThreads(c), composer: await renderMenus(c) }),
			subscribe: onAny(subscribeThreads, subscribeConnectors),
		});
	});

	app.get(
		"/c/:id",
		onConversation(async (c, conversation) => {
			const view = await viewState(conversation, context);
			try {
				const my = me(c);
				const whole = withAsked(await wholeView(conversation, view.value), await my.asked(conversation.id));
				const forks = await my.forkMarks(conversation.id);
				return await renderPage(c, { id: conversation.id, view: { ...whole, forks } });
			} finally {
				view.dispose();
			}
		}),
	);

	app.post(
		"/c/:id/stream",
		onConversation(async (c, conversation) => {
			const agent = c.get("agent");
			const language = languageOf(c);
			const my = me(c);
			return streamConversation(c, conversation, language, agent.toolLabels, {
				render: () => renderChrome(c, conversation.id),
				composer: () => renderMenus(c, conversation.id),
				notes: () => my.notes.read(),
				panel: () => my.library.context(conversation.id),
				authors: () => authorsOf(my, conversation.id),
				versions: (entries) => versionsOf(my, entries),
				forks: () => my.forkMarks(conversation.id),
				asked: () => my.asked(conversation.id),
				requests: () => my.requestIds(conversation.id),
				model: () => my.model.of(conversation.id),
				spend: async () => {
					await agent.usageRecorded();
					const cost = await my.conversationSpend(conversation.id);
					return (await SpendWarning({ cost, language })?.toString()) ?? "";
				},
				// Made private, or deleted, while the page was open: the stream ends, and its next connection 404s.
				allowed: async () => (await my.get(conversation.id)) !== undefined,
				subscribe: onAny(agent.subscribeThreads, agent.subscribeConnectors, (listener) =>
					agent.subscribeConversation(conversation.id, listener),
				),
			});
		}),
	);

	// The composer menu's switch: the conversation reads the library, or no longer does.
	app.post(
		"/c/:id/library/access",
		onConversation(async (c, conversation) => {
			if (!c.get("agent").computer) {
				return c.notFound();
			}
			const form = await c.req.parseBody();
			await me(c).library.setAccess(conversation, form.library === "on");
			return c.body(null, 204);
		}),
	);

	// The composer menu's connector switches (`connector-<id>`), anyone's who writes in the conversation: it has the
	// connector, or no longer does, from its next request, whatever its person chooses in Settings.
	app.post(
		"/c/:id/connectors/:connector",
		onConversation(async (c, conversation) => {
			const id = c.req.param("connector") ?? "";
			const on = field(await c.req.parseBody(), `connector-${id}`) === "on";
			return (await me(c).connectors.toggle(conversation.id, id, on)) ? c.body(null, 204) : c.notFound();
		}),
	);

	// The composer's model picker, anyone's who writes in the conversation: from its next message, which a line in the
	// transcript marks, it answers with the entry of MODELS named. A name that is no entry is a 400 (app.tsx).
	app.post(
		"/c/:id/model",
		onConversation(async (c, conversation) => {
			await me(c).model.choose(conversation.id, field(await c.req.parseBody(), "model"));
			return c.body(null, 204);
		}),
	);

	// The thread menu's Move to a project, or out of the one it is in (no `project`).
	app.post(
		"/c/:id/project",
		onConversation(async (c, conversation) => {
			const value = field(await c.req.parseBody(), "project");
			const project = wholeNumber(value);
			if (value !== "" && project === undefined) {
				return c.text("Bad project", 400);
			}
			await me(c).projects.move(conversation.id, project, languageOf(c));
			return threadsResponse(c);
		}),
	);

	// The thread menu's Share with the family, or Make private: only its owner's menu offers either.
	for (const change of ["share", "unshare"] as const) {
		app.post(
			`/c/:id/${change}`,
			onConversation(async (c, conversation) => {
				await me(c).share(conversation.id, change === "share");
				return threadsResponse(c);
			}),
		);
	}

	app.post(
		"/c/:id/abort",
		onConversation(async (c, conversation) => {
			// abort() resolves once the conversation is idle; the page updates through the stream meanwhile.
			void conversation.abort(context).catch((error) => console.error("abort failed", error));
			return c.body(null, 204);
		}),
	);

	for (const change of THREAD_CHANGES) {
		app.post(
			`/c/:id/${change}`,
			onConversation(async (c, conversation) => {
				await me(c).changeThread(conversation.id, change);
				return threadsResponse(c);
			}),
		);
	}

	app.post(
		"/c/:id/rename",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody();
			const title = field(form, "title").trim();
			if (title === "" || title.length > MAX_MESSAGE) {
				return c.text("Bad title", 400);
			}
			await me(c).rename(conversation.id, title);
			return threadsResponse(c);
		}),
	);

	app.post(
		"/c/:id/delete",
		onConversation(async (c, conversation) => {
			const my = me(c);
			const before = await my.list(languageOf(c), openOn(c));
			await my.remove(conversation);
			if (openOn(c) !== conversation.id) {
				return threadsResponse(c);
			}
			// The page showed the thread that is gone: open the next one down its part of the list, the one above when it
			// was the last, or a new chat.
			const index = before.findIndex((chat) => chat.id === conversation.id);
			const same = (chat: ChatSummary | undefined) => chat !== undefined && chat.archived === before[index]?.archived;
			const next = [before[index + 1], before[index - 1]].find(same);
			return goTo(c, next === undefined ? "/" : `/c/${next.id}`);
		}),
	);

	// A conversation's page says it shows, or no longer shows, the conversation: while it does, its answers notify
	// nobody (app/notifications.js says so when the page is shown or hidden, and every minute between).
	app.post(
		"/c/:id/reading",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody();
			const page = pageId(form.page);
			if (page === undefined) {
				return c.text("Bad page", 400);
			}
			me(c).reading(conversation.id, page, field(form, "shown") === "true");
			return c.body(null, 204);
		}),
	);
}
