// What Pi Durable stored of the app's documents, every revision of them, read beside the app as a second reader: what a
// deleted conversation leaves must be gone from the older revisions too, not only from the current value.
import { DatabaseSync } from "node:sqlite";
import { ROUTINE_RUN_TASK } from "../src/extensions/routines/routines.ts";

/** The documents whose stored revisions never name a deleted conversation. */
export const FORGETTING = [
	"notes.notebook",
	"notes.versions",
	"library.files",
	"routines.definitions",
	"routines.latest-runs",
] as const;

/** One stored revision: its document's kind and key, whether it is a whole value or a change, and its JSON. */
export type StoredRevision = { kind: string; key: string; revision: "base" | "delta"; content: string };

/** Every stored revision of the documents of `kinds` in the database at `path`, by document, oldest first. */
export function storedRevisions(path: string, kinds: readonly string[] = FORGETTING): StoredRevision[] {
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		return db
			.prepare(
				`SELECT d.kind AS kind, d.key_value AS key, r.kind AS revision, r.content AS content
				FROM document_revisions r JOIN documents d ON d.id = r.document_id
				WHERE d.kind IN (${kinds.map(() => "?").join(", ")}) ORDER BY d.id, r.seq`,
			)
			.all(...kinds) as StoredRevision[];
	} finally {
		db.close();
	}
}

/**
 * Whether JSON `value`, stored under `key`, names conversation `id`: as a source's or a run's `conversation`, among a
 * note's `conversations`, as the conversation a routine was proposed in (`from`, a day when it is a rule's), or in a
 * link to its page. Ids are small numbers, so only those places count.
 */
function holds(value: unknown, id: number, key?: string | number): boolean {
	if (typeof value === "string") {
		return new RegExp(`/c/${id}(?!\\d)`).test(value);
	}
	if (typeof value === "number") {
		return value === id && (key === "conversation" || key === "conversations" || key === "from");
	}
	if (Array.isArray(value)) {
		return value.some((item, index) => holds(item, id, key === "conversations" ? key : index));
	}
	if (value !== null && typeof value === "object") {
		return Object.entries(value).some(([name, item]) => holds(item, id, name));
	}
	return false;
}

/** Whether `revision` names conversation `id`: a base's whole value, or each change of a delta at its path. */
export function names(revision: StoredRevision, id: number): boolean {
	const content: unknown = JSON.parse(revision.content);
	if (revision.revision === "base") {
		return holds(content, id);
	}
	return (content as unknown[][]).some(([kind, path, ...rest]) => {
		if (kind === "r") {
			return holds(path, id);
		}
		const segments = path as (string | number)[];
		const key = segments.includes("conversations") ? "conversations" : segments.at(-1);
		switch (kind) {
			case "s":
				return holds(rest[0], id, key);
			case "a":
				return holds(rest[0], id);
			case "p":
				return holds(rest[2], id, key);
			default:
				return false;
		}
	});
}

/** The stored revisions of the documents of `kinds` at `path` that name any of conversations `ids`. */
export function naming(path: string, ids: readonly number[], kinds: readonly string[] = FORGETTING): StoredRevision[] {
	return storedRevisions(path, kinds).filter((revision) => ids.some((id) => names(revision, id)));
}

/** The documents, as `kind key`, of which `revisions` hold more than one whole value: a delta, or older revisions. */
export function notWhole(revisions: readonly StoredRevision[]): string[] {
	const stored = Map.groupBy(revisions, (revision) => `${revision.kind} ${revision.key}`);
	return [...stored]
		.filter(([, kept]) => kept.length !== 1 || kept[0]?.revision !== "base")
		.map(([document]) => document);
}

/** The tasks of the routines' runs in the database at `path`, oldest first: their status and their input, as stored. */
export function runTasks(
	path: string,
): { status: string; input: { routine: number; conversation?: number; [name: string]: unknown } }[] {
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		const rows = db.prepare("SELECT status, record FROM tasks WHERE kind = ? ORDER BY id").all(ROUTINE_RUN_TASK) as {
			status: string;
			record: string;
		}[];
		return rows.map(({ status, record }) => ({ status, input: JSON.parse(record).input }));
	} finally {
		db.close();
	}
}
