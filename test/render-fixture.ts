// What the interface's tests draw: entries, calls and results as the transcript holds them, conversations as the
// sidebar lists them, and the HTML of what they drew.
import type { ChatSummary } from "../src/extensions/conversations/chat-list.ts";

/** A summary's own fields: the person's, not shared, last written in now, as a list read today shows it. */
export const MINE = {
	mine: true,
	owner: { email: "me@localhost", name: "Me" },
	shared: false,
	lastMessageAt: Date.now(),
};

let lastId = 0;
/** An entry's id, which no other of the file's has. */
export const nextId = () => {
	lastId += 1;
	return lastId;
};

/** An entry of the person's message `text`. */
export const user = (text: string, timestamp = 0) => ({
	id: nextId(),
	kind: "pi.user",
	model: [{ role: "user", content: text, timestamp }],
});

/** An entry of the assistant's answer `text`, which ended as `stopReason` says. */
export const assistant = (text: string, stopReason = "stop", errorMessage?: string) => ({
	id: nextId(),
	kind: "pi.assistant",
	model: [
		{
			role: "assistant",
			content: [{ type: "text", text }],
			stopReason,
			errorMessage,
			usage: {},
			api: "x",
			provider: "x",
			model: "x",
		},
	],
});

/** A conversation's view, of `entries` and the documents of `docs`. */
export const view = (entries: unknown[], docs: Record<string, unknown> = {}) =>
	// biome-ignore lint/suspicious/noExplicitAny: test fixtures stand in for Pi Durable's records
	({ conversation: {}, entries, docs }) as any;

/** What `node` draws. */
export const html = async (node: { toString(): string | Promise<string> }) => String(await node.toString());

/** `text` as the page holds it. */
export const escaped = (text: string) => text.replaceAll("'", "&#39;");

/** Conversation `id` as the sidebar lists it. */
export const chat = (id: number, title: string, extra: Partial<ChatSummary> = {}) =>
	({ id, title, pinned: false, archived: false, ...MINE, ...extra }) as ChatSummary;

export const DAY = 24 * 60 * 60 * 1000;

/** Friday 23 October 2026, 15:00 UTC. */
export const NOW = Date.UTC(2026, 9, 23, 15);

/** A picture someone attached. */
export const photo = { sha: "a".repeat(64), name: "photo.png", size: 2048, type: "image/png", origin: "upload" };

/** A committed response made of `content`, which ends in tool calls. */
export const calls = (content: unknown[]) => ({
	id: nextId(),
	kind: "pi.assistant",
	model: [{ role: "assistant", content, stopReason: "toolUse", usage: {}, api: "x", provider: "x", model: "x" }],
});

/** A call of tool `name`, for `calls`. */
export const toolCall = (id: string, name: string) => ({ type: "toolCall", id, name, arguments: {} });

/** The entry of a call's result, with its `details`. */
export const toolResult = (toolCallId: string, toolName: string, details?: unknown, isError = false) => ({
	id: nextId(),
	kind: "pi.tool-result",
	model: [
		{
			role: "toolResult",
			toolCallId,
			toolName,
			content: [{ type: "text", text: "ok" }],
			details,
			isError,
			timestamp: 0,
		},
	],
});

/** The documents of a conversation at rest on the card of call `id` of tool `tool`, which shows `details`. */
export const waiting = (id: string, tool: string, details: unknown) => ({
	"pi.live": {
		run: { taskId: 1, inputs: [], turns: 1 },
		tools: [{ callId: id, name: tool, status: "sleeping", taskId: 2 }],
	},
	"approvals.waiting": { calls: { [id]: { task: 2, tool, details } } },
});
