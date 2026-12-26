// The files the assistant handed over (`HandOver`), as a history tells them, and where each is in the workspace of the
// conversation that reads it: what a fork puts back in its own, and what a deletion removes.

import { posix } from "node:path";
import type { ConversationId, EntryRecord } from "@earendil-works/pi-durable";
import { artifactOf, type StoredFile } from "./files.ts";

/** The tool that hands a file over, by its `path`, and the directory a conversation's paths are read from. */
export type HandOver = { tool: string; dirOf: (id: ConversationId) => string };

/**
 * A file the assistant handed over: what a call of the tool made, the path the call named, and the conversation whose
 * workspace it read, which in a fork's history may be one of its parents.
 */
type MadeFile = { file: StoredFile; path: string; conversationId: ConversationId };

/** The files the assistant handed over with `tool` in `entries`, oldest first. */
export function handOvers(entries: readonly EntryRecord[], { tool }: Pick<HandOver, "tool">): MadeFile[] {
	const asked = new Map<string, unknown>();
	const made: MadeFile[] = [];
	for (const entry of entries) {
		for (const message of entry.model ?? []) {
			for (const part of message.role === "assistant" ? message.content : []) {
				if (part.type === "toolCall" && part.name === tool) {
					asked.set(part.id, part.arguments.path);
				}
			}
			const file = message.role === "toolResult" && message.toolName === tool ? artifactOf(message.details) : undefined;
			const path = message.role === "toolResult" ? asked.get(message.toolCallId) : undefined;
			if (file !== undefined && typeof path === "string") {
				made.push({ file, path, conversationId: entry.conversationId });
			}
		}
	}
	return made;
}

/**
 * `path`, as a tool of conversation `id` was given it, relative to that conversation's directory, which is its home
 * too: an absolute path under it is made relative, and two spellings of one path (`./a.txt`, `a.txt`) are one.
 * `undefined` for a path that is not inside the directory.
 */
export function inWorkspace(path: string, id: ConversationId, { dirOf }: Pick<HandOver, "dirOf">): string | undefined {
	if (path.startsWith("file://")) {
		return undefined;
	}
	const asked = path === "~" || path.startsWith("~/") ? `.${path.slice(1)}` : path;
	const inside = posix.isAbsolute(asked) ? posix.relative(dirOf(id), asked) : posix.normalize(asked);
	if (inside === "" || inside === "." || inside === ".." || inside.startsWith("../")) {
		return undefined;
	}
	// A folder named `~` in the directory is not the home the environment reads a leading `~` as.
	return inside === "~" || inside.startsWith("~/") ? `./${inside}` : inside;
}

/**
 * Where in its workspace the assistant handed `file` over from: the path of the last call that made it, which a
 * deletion removes too. Relative to the conversation's directory when it is inside the directory of the conversation
 * that handed it over, so a deletion in a fork removes the copy put back there.
 */
export function artifactPath(
	entries: readonly EntryRecord[],
	file: Pick<StoredFile, "sha" | "name">,
	handOver: HandOver,
): string | undefined {
	const last = handOvers(entries, handOver).findLast(
		(made) => made.file.sha === file.sha && made.file.name === file.name,
	);
	return last === undefined ? undefined : (inWorkspace(last.path, last.conversationId, handOver) ?? last.path);
}
