// The global search (Ctrl K or ⌘K): what one person reads, found by what it is called and what it says, and the
// actions the page runs. Titles are searched first and on every keystroke; the text of conversations only from
// TEXT_FROM characters on, over the person's TEXT_CONVERSATIONS latest, read once per process and read again only when
// a commit adds to it.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import type { ConversationId, EntryRecord, Harness } from "@earendil-works/pi-durable";
import { type AppsData, appName, appPath, shownApps } from "../extensions/cliquet-apps/apps-model.ts";
import type { ChatSummary } from "../extensions/conversations/chat-list.ts";
import { isMessageEntry } from "../extensions/conversations/message-model.ts";
import { textOfUserEntry } from "../extensions/conversations/said.ts";
import { firstMessage } from "../extensions/conversations/steps.ts";
import type { LibraryData } from "../extensions/library/library.ts";
import type { NotesData } from "../extensions/notes/note-model.ts";
import { type AnswerData, answerText, REPLIED } from "../extensions/questions/ask.ts";
import type { RoutineItem } from "../extensions/routines/routine-changes.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { entriesOf } from "../shared/scan.ts";
import { unaccented, wholeEnds } from "../shared/text.ts";

/** The groups of results, in the order the dialog shows them. */
const SEARCH_GROUPS = ["conversations", "notes", "documents", "routines", "apps", "actions"] as const;
export type SearchGroup = (typeof SEARCH_GROUPS)[number];

/** What the page does for an action that opens no page. */
type SearchAction = "settings" | "theme-light" | "theme-dark";

/** What a result's icon shows. */
export type SearchIconName =
	"conversation" | "note" | "project" | "document" | "routine" | "app" | "new" | "settings" | "light" | "dark";

/**
 * One result: its title, where it opens (`href`) or what the page does (`action`), and its line of context: the text
 * that matched (`snippet`), else what it is (`detail`), with its project and its date when it has them.
 */
export type SearchResult = {
	/** Stable for the same thing, and unique in the list: the keyboard marks the row by it. */
	key: string;
	icon: SearchIconName;
	title: string;
	href?: string;
	action?: SearchAction;
	snippet?: string;
	detail?: string;
	project?: string;
	at?: number;
	archived?: boolean;
};

/** The results, by group in SEARCH_GROUPS' order, each group's best first; `recent` when the query was empty. */
export type SearchResults = {
	query: string;
	recent: boolean;
	groups: { group: SearchGroup; results: SearchResult[] }[];
};

/** What one person reads, which the search looks through: nothing else is ever searched. */
export type SearchSources = {
	conversations: readonly ChatSummary[];
	notes: NotesData;
	routines: readonly RoutineItem[];
	/** Each library they read, by its note, with what its page names it after; absent without a sandbox. */
	libraries?: readonly { note: number; owner: string; data: LibraryData }[];
	/** The family's apps, when there is an apps service. */
	apps?: AppsData;
	/** Whether the Documents page exists. */
	documents: boolean;
	/** The text of a conversation the person reads, as written and folded, for a search of its messages. */
	textOf(id: ConversationId): Promise<Text>;
};

/** Results each group shows at most. */
export const GROUP_MAX = 8;
/** A query shorter than this finds conversations by their titles only, not by their messages. */
const TEXT_FROM = 3;
/** How many of the person's latest conversations a search of messages reads. */
export const TEXT_CONVERSATIONS = 200;
/** What a query keeps of what is typed: a search box is not a place for whole pages. */
const QUERY_MAX = 100;
/** How much of a conversation's messages the search reads, from its start. */
const TEXT_MAX = 100_000;
/** How much text a snippet shows around what matched. */
const SNIPPET_BEFORE = 30;
const SNIPPET_LENGTH = 110;

/** `text` as the search compares it: lowercase and without accents, so "meteo" finds "Météo". */
function fold(text: string): string {
	return unaccented(text).toLowerCase();
}

/** A text as written, and folded once, for a long one searched again and again. */
export type Text = { text: string; folded: string };

export const written = (text: string): Text => ({ text, folded: fold(text) });

/** How well `title` and `body` match the query's words, all of which must be found: lower is better. */
function rankOf(words: readonly string[], title: string, body?: Text): number | undefined {
	const folded = fold(title);
	if (words.every((word) => folded.includes(word))) {
		return folded.startsWith(words[0] ?? "") ? 0 : 1;
	}
	return body !== undefined && words.every((word) => folded.includes(word) || body.folded.includes(word))
		? 2
		: undefined;
}

/** How far around what matched a snippet looks, in the text as written: folding seldom changes a text's length. */
const SNIPPET_WINDOW = 400;

/**
 * A line of `body` around the first of `words` it holds, cut at both ends. The words are looked for again in the text
 * around it folded one character at a time, so where they are maps back to the text as written.
 */
export function snippetOf(body: Text, words: readonly string[]): string | undefined {
	const first = Math.min(...words.map((word) => body.folded.indexOf(word)).filter((index) => index >= 0));
	if (!Number.isFinite(first)) {
		return undefined;
	}
	const offset = Math.max(0, first - SNIPPET_WINDOW);
	const text = body.text.slice(offset, first + SNIPPET_WINDOW);
	const starts: number[] = [];
	let folded = "";
	let at = 0;
	for (const char of text) {
		const part = fold(char);
		starts.push(...Array<number>(part.length).fill(at));
		folded += part;
		at += char.length;
	}
	const found = words.map((word) => folded.indexOf(word)).filter((index) => index >= 0);
	if (found.length === 0) {
		return undefined;
	}
	const from = Math.max(0, offset + (starts[Math.min(...found)] ?? 0) - SNIPPET_BEFORE);
	const line = wholeEnds(body.text.slice(from, from + SNIPPET_LENGTH))
		.replace(/\s+/g, " ")
		.trim();
	return `${from > 0 ? "…" : ""}${line}${from + SNIPPET_LENGTH < body.text.length ? "…" : ""}`;
}

/** The best `GROUP_MAX` of what matched, by rank, then as `order` sorts them. */
function best<T>(ranked: readonly { rank: number; item: T }[], order: (a: T, b: T) => number): T[] {
	return ranked
		.toSorted((a, b) => a.rank - b.rank || order(a.item, b.item))
		.slice(0, GROUP_MAX)
		.map((match) => match.item);
}

const latestFirst = (a: ChatSummary, b: ChatSummary) => b.lastMessageAt - a.lastMessageAt;

/** A conversation as a result. */
function conversationResult(chat: ChatSummary, snippet?: string): SearchResult {
	return {
		key: `c${chat.id}`,
		icon: "conversation",
		title: chat.title,
		href: `/c/${chat.id}`,
		snippet,
		project: chat.project?.title,
		at: chat.lastMessageAt,
		archived: chat.archived || undefined,
	};
}

/** Their conversations: by title, then, from TEXT_FROM characters on, by what their latest ones say. */
async function conversations(sources: SearchSources, words: readonly string[], long: boolean) {
	const byDate = sources.conversations.toSorted(latestFirst);
	const read = new Set(byDate.slice(0, TEXT_CONVERSATIONS).map((chat) => chat.id));
	const texts = await Promise.all(
		byDate.map((chat) =>
			!long || !read.has(chat.id) || rankOf(words, chat.title) !== undefined ? undefined : sources.textOf(chat.id),
		),
	);
	const ranked: { rank: number; item: { chat: ChatSummary; text?: Text } }[] = [];
	byDate.forEach((chat, index) => {
		const text = texts[index];
		const rank = rankOf(words, chat.title, text);
		if (rank !== undefined) {
			ranked.push({ rank, item: { chat, text } });
		}
	});
	// Each group is already latest first: the sort is stable. Only what is shown gets a snippet.
	return best(ranked, () => 0).map(({ chat, text }) =>
		conversationResult(chat, text === undefined ? undefined : snippetOf(text, words)),
	);
}

/** Their notes and the family's: by title and other names, then by what they say. Trashed and merged ones are gone. */
function notes(sources: SearchSources, words: readonly string[], language: Language): SearchResult[] {
	const ranked: { rank: number; item: SearchResult }[] = [];
	for (const note of sources.notes.notes) {
		if (note.state === "trashed" || note.mergedInto !== undefined) {
			continue;
		}
		const title = note.special === "family" ? t(language, "noteFamily") : note.title;
		const body = written(`${note.summary}\n${note.body}`);
		const rank = rankOf(words, [title, ...note.aliases].join(" "), body);
		if (rank === undefined) {
			continue;
		}
		const project = note.project === true;
		ranked.push({
			rank,
			item: {
				key: `n${note.id}`,
				icon: project ? "project" : "note",
				title,
				href: project ? `/projects/${note.id}` : `/notes/${note.id}`,
				snippet: rank === 2 ? snippetOf(body, words) : undefined,
				detail: note.special === undefined ? note.summary : undefined,
				at: note.changed.at,
				archived: note.state === "archived" || undefined,
			},
		});
	}
	return best(ranked, (a, b) => (b.at ?? 0) - (a.at ?? 0));
}

/** The files of the libraries they read: by name, then by description. */
function documents(sources: SearchSources, words: readonly string[]): SearchResult[] {
	const ranked: { rank: number; item: SearchResult }[] = [];
	for (const library of sources.libraries ?? []) {
		for (const file of library.data.files) {
			const description = written(file.description);
			const rank = rankOf(words, file.name, description);
			if (rank === undefined) {
				continue;
			}
			ranked.push({
				rank,
				item: {
					key: `d${library.note}-${file.id}`,
					icon: "document",
					title: file.name,
					href: `/library#library-file-${library.note}-${file.id}`,
					snippet: rank === 2 ? snippetOf(description, words) : undefined,
					detail: rank === 2 ? undefined : file.description || undefined,
					project: library.owner,
				},
			});
		}
	}
	return best(ranked, () => 0);
}

/** Their routines and the family's, archived ones aside: by title, then by prompt. */
function routines(sources: SearchSources, words: readonly string[]): SearchResult[] {
	const ranked: { rank: number; item: SearchResult }[] = [];
	for (const { routine } of sources.routines) {
		const prompt = written(routine.prompt);
		const rank = routine.archived === true ? undefined : rankOf(words, routine.title, prompt);
		if (rank === undefined) {
			continue;
		}
		ranked.push({
			rank,
			item: {
				key: `s${routine.id}`,
				icon: "routine",
				title: routine.title,
				href: `/scheduled#schedule-${routine.id}`,
				snippet: rank === 2 ? snippetOf(prompt, words) : undefined,
				detail: rank === 2 ? undefined : routine.prompt,
			},
		});
	}
	return best(ranked, () => 0);
}

/** The family's apps, but those hidden from Mamilou: by name, then by description. */
function apps(sources: SearchSources, words: readonly string[]): SearchResult[] {
	const ranked: { rank: number; item: SearchResult }[] = [];
	for (const row of shownApps(sources.apps)) {
		const rank = rankOf(words, appName(row.app), written(row.description));
		if (rank !== undefined) {
			ranked.push({
				rank,
				item: {
					key: `a${row.app}`,
					icon: "app",
					title: appName(row.app),
					href: appPath(row.app),
					detail: row.description || undefined,
				},
			});
		}
	}
	return best(ranked, () => 0);
}

/**
 * What the dialog offers to do: a new conversation, in each active project too, the pages, the Projects page last as
 * the sidebar has it, Settings and the theme.
 */
function actions(sources: SearchSources, words: readonly string[], language: Language): SearchResult[] {
	const all: SearchResult[] = [
		{ key: "new", icon: "new", title: t(language, "newConversation"), href: "/" },
		...sources.notes.notes
			.filter((note) => note.project === true && note.state === "active")
			.map(
				(note): SearchResult => ({
					key: `new${note.id}`,
					icon: "new",
					title: t(language, "searchNewIn", { project: note.title }),
					href: `/projects/${note.id}/new`,
				}),
			),
		{ key: "notes", icon: "note", title: t(language, "notes"), href: "/notes" },
		...(sources.documents
			? [{ key: "documents", icon: "document", title: t(language, "library"), href: "/library" } as const]
			: []),
		{ key: "routines", icon: "routine", title: t(language, "routines"), href: "/scheduled" },
		...(sources.apps === undefined
			? []
			: [{ key: "apps", icon: "app", title: t(language, "apps"), href: "/apps" } as const]),
		{ key: "projects", icon: "project", title: t(language, "projects"), href: "/projects" },
		{ key: "settings", icon: "settings", title: t(language, "settings"), action: "settings" },
		{ key: "light", icon: "light", title: t(language, "searchThemeLight"), action: "theme-light" },
		{ key: "dark", icon: "dark", title: t(language, "searchThemeDark"), action: "theme-dark" },
	];
	return words.length === 0 ? all : all.filter((action) => rankOf(words, action.title) !== undefined);
}

/**
 * What `query` finds in `sources`. An empty query gives the latest conversations, but archived ones, and every action.
 */
export async function find(sources: SearchSources, query: string, language: Language): Promise<SearchResults> {
	const typed = query.trim().slice(0, QUERY_MAX);
	const words = fold(typed)
		.split(/\s+/)
		.filter((word) => word !== "");
	if (words.length === 0) {
		const recent = sources.conversations
			.filter((chat) => !chat.archived)
			.toSorted(latestFirst)
			.slice(0, GROUP_MAX)
			.map((chat) => conversationResult(chat));
		return {
			query: typed,
			recent: true,
			groups: [
				{ group: "conversations", results: recent },
				{ group: "actions", results: actions(sources, words, language) },
			],
		};
	}
	const found: Record<SearchGroup, SearchResult[]> = {
		conversations: await conversations(sources, words, fold(typed).length >= TEXT_FROM),
		notes: notes(sources, words, language),
		documents: documents(sources, words),
		routines: routines(sources, words),
		apps: apps(sources, words),
		actions: actions(sources, words, language),
	};
	return { query: typed, recent: false, groups: SEARCH_GROUPS.map((group) => ({ group, results: found[group] })) };
}

/**
 * What a conversation says, for the search, by id: what each person wrote and the text of each answer, up to TEXT_MAX
 * characters. Read once per process, and again once a commit adds an entry to it. It takes only ids the caller found
 * in the person's own list: it reads any conversation it is given.
 */
export function conversationTexts(harness: Harness) {
	const context = BACKGROUND_CONTEXT;
	const texts = new Map<ConversationId, Promise<Text>>();
	harness.observeCommits({
		advance: (publication) => {
			for (const change of publication.changes) {
				if (change.type === "entry") {
					texts.delete(change.value.conversationId);
				}
			}
		},
		end: () => {},
	});

	function partsOf(entry: EntryRecord): string {
		if (isMessageEntry(entry)) {
			return textOfUserEntry(entry);
		}
		if (entry.kind === REPLIED) {
			return answerText((entry.data as AnswerData).answers);
		}
		const answer = firstMessage(entry, "assistant");
		return answer === undefined
			? ""
			: contentText(
					answer.content.filter((part) => part.type === "text"),
					" ",
				);
	}

	async function read(id: ConversationId): Promise<Text> {
		const conversation = await harness.conversation(id, context);
		if (conversation === undefined) {
			return written("");
		}
		let text = "";
		for await (const entry of entriesOf(conversation, { order: "ascending" }, context)) {
			const part = partsOf(entry);
			if (part !== "") {
				text += `${part}\n`;
			}
			if (text.length >= TEXT_MAX) {
				break;
			}
		}
		return written(text.slice(0, TEXT_MAX));
	}

	return (id: ConversationId): Promise<Text> => {
		let text = texts.get(id);
		if (text === undefined) {
			text = read(id);
			texts.set(id, text);
			// A read that failed is tried again by the next search.
			text.catch(() => texts.delete(id));
		}
		return text;
	};
}
