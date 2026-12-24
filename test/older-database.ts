// What an older version of the app stored (`stored-names.sql`, which says what it holds), and what a database holds.
import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

export const OLDER = readFileSync(new URL("./stored-names.sql", import.meta.url), "utf8");

export type Row = Record<string, SQLOutputValue>;
export type Rows = Record<string, Row[]>;

/** Every row of every table. */
export function rowsOf(path: string): Rows {
	const db = new DatabaseSync(path);
	try {
		const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
		return Object.fromEntries(
			tables.map(({ name }) => [
				name,
				db
					.prepare(`SELECT * FROM ${name} ORDER BY 1, 2`)
					.all()
					.map((row) => ({ ...row })),
			]),
		) as Rows;
	} finally {
		db.close();
	}
}

/** SQL that gives a conversation its access again under the new name: `retired`, in use while it is NULL. */
export const bothNames = (retired: string) => `
	INSERT INTO record_ids VALUES (9000, 'document');
	INSERT INTO documents VALUES (9000, 'conversations.access', 0, '', 'conversation', 1, 1, ${retired},
		'{"id":9000,"kind":"conversations.access","scope":{"kind":"conversation","conversationId":1},"createdAt":1}');
	INSERT INTO document_revisions VALUES (9000, 1, 'base', 3, '{}');
	UPDATE durable_metadata SET next_id = '9001';`;
