// The libraries as conversations reach them: which a conversation reads (`librariesOf`), the model's tools that open
// a file or ask for one, what the person is asked first (`libraryApprovals`), and what a project collects from its
// conversations. Their stored lists, the cards and the
// text the model reads of them are library.ts's, which the interface reads without reaching the notes' or threads'
// storage.

import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
	type ConversationId,
	defineExtension,
	defineTool,
	type Extension,
	type JsonObject,
	section,
	type ToolExecutionApi,
	type ToolExecutionResult,
	type Tx,
} from "@earendil-works/pi-durable";
import { arr, obj, opt, str } from "@earendil-works/pi-schema";
import { cleanName } from "../../shared/file-names.ts";
import type { Language } from "../../shared/language.ts";
import { Files, type StoredFile } from "../conversations/files.ts";
import { audienceOf, Thread, threadState } from "../conversations/threads.ts";
import type { Source } from "../notes/note-model.ts";
import { Notes, notesFor, projectNote, readNotes } from "../notes/notes.ts";
import {
	addToLibrary,
	emptyLibrary,
	familyNote,
	fileLine,
	fromOtherProject,
	grantedIn,
	grantFiles,
	grantOf,
	LIBRARY_EXTENSION,
	LIBRARY_OPEN_TOOL,
	LIBRARY_REQUEST_TOOL,
	type Libraries,
	Library,
	type LibraryData,
	LibraryError,
	type LibraryFile,
	type LibraryOpenDetails,
	type LibraryRequestDetails,
	libraryPrompt,
	pathsIn,
	REQUEST_MAX,
	type Reader,
	requestedFiles,
	requestedPaths,
	resolve,
	writeLibrary,
} from "./library.ts";
import type { LibraryNeeds } from "./library-needs.ts";

/**
 * The libraries conversation `id` reads, as they are now: the family's, and its project's when the conversation's
 * audience reads that project, which a private project's shared conversation does not.
 */
export async function librariesOf(read: Reader, id: ConversationId, context: Context): Promise<Libraries> {
	const thread = await threadState(read, id, context);
	const notes = notesFor(await readNotes(read, context), audienceOf(thread));
	const libraries: Libraries = {};
	const family = familyNote(notes);
	if (family !== undefined) {
		libraries.family = {
			note: family,
			data: (await read.snapshot(Library, String(family), context)) ?? emptyLibrary(),
		};
	}
	const project = projectNote(notes, thread.project);
	if (project !== undefined) {
		libraries.project = {
			note: project.id,
			title: project.title,
			data: (await read.snapshot(Library, String(project.id), context)) ?? emptyLibrary(),
		};
	}
	return libraries;
}

const PATHS_DESCRIPTION =
	"Paths of the library's files, as the index or library_open gives them: library/<name> for the family's, project/<name> for the project's.";

/**
 * What the model reads of the libraries it can open: the family's files, which `has` says it was given, then its
 * project's.
 */
function listing(libraries: Libraries, has: (note: number, file: LibraryFile) => boolean): string {
	const { family, project } = libraries;
	const lines = [
		family === undefined || family.data.files.length === 0
			? "The family's library is empty."
			: "The family's library (library/):",
	];
	for (const file of family?.data.files ?? []) {
		const mark = has(family?.note ?? 0, file) ? " [this conversation has it]" : ` [ask with ${LIBRARY_REQUEST_TOOL}]`;
		lines.push(fileLine("library", file, mark));
	}
	if (project !== undefined) {
		lines.push(
			"",
			project.data.files.length === 0
				? `The project ${project.title} has no files yet.`
				: `The project ${project.title}'s library (project/), opened without asking:`,
			...project.data.files.map((file) => fileLine("project", file)),
		);
	}
	return lines.join("\n");
}

const openFiles = defineTool({
	name: LIBRARY_OPEN_TOOL,
	description: [
		"Without paths, list the library files this conversation can read: the family's, saying which it already has, and its project's.",
		"With paths, open files this conversation may read, its project's and the family's ones the person allowed here: each is copied into library/ or project/ in your directory before your next command, at its latest version.",
		`A family file not allowed yet is not opened: ask for it with ${LIBRARY_REQUEST_TOOL}.`,
	].join(" "),
	parameters: obj(
		{
			paths: opt(arr(str(), { description: PATHS_DESCRIPTION, maxItems: 50 })),
		},
		{ open: true },
	),
	// Listing a granted file again is idempotent: running it twice lists nothing twice.
	replay: "safe",
	execute: async (args, api, context) => {
		const libraries = await librariesOf(api, api.conversationId, context);
		const listed = (await api.snapshot(Files, api.conversationId, context))?.files ?? [];
		const granted = grantedIn(listed);
		const has = (note: number, file: LibraryFile) => granted.has(`${note}/${file.id}`);
		const paths = args.paths ?? [];
		if (paths.length === 0) {
			return { output: [{ type: "text", text: listing(libraries, has) }] };
		}
		const readable: StoredFile[] = [];
		const ask: string[] = [];
		const missing: string[] = [];
		for (const path of paths) {
			const found = resolve(libraries, path);
			if (found === undefined) {
				missing.push(path);
			} else if (found.dir === "project" || has(found.note, found.file)) {
				readable.push(grantOf(found.file, found.note, found.dir));
			} else {
				ask.push(`library/${found.file.name}`);
			}
		}
		const opened = await api.commit(async (tx) => {
			// Shared or moved since its libraries were read, it left its project, whose files must not follow it.
			const { project } = await tx.doc(Thread, api.conversationId);
			const still = readable.filter((file) => !fromOtherProject(file, project));
			await grantFiles(tx, api.conversationId, still);
			return still;
		}, context);
		missing.push(...readable.filter((file) => !opened.includes(file)).map((file) => `project/${file.name}`));
		if (opened.length === 0 && ask.length === 0) {
			throw new LibraryError(
				`The library has no ${missing.join(", ")}: ${LIBRARY_OPEN_TOOL} without paths lists what it has.`,
			);
		}
		const said: string[] = [];
		if (opened.length > 0) {
			said.push(
				`Opened ${opened.map((file) => `${file.library?.dir}/${file.name}`).join(", ")}: in your directory before your next command, at its latest version. Read it there.`,
			);
		}
		if (ask.length > 0) {
			said.push(`Not allowed in this conversation yet: ${ask.join(", ")}. Ask for it with ${LIBRARY_REQUEST_TOOL}.`);
		}
		if (missing.length > 0) {
			said.push(`Not in the library: ${missing.join(", ")}.`);
		}
		return {
			output: [{ type: "text", text: said.join(" ") }],
			details: { files: opened } satisfies LibraryOpenDetails,
		};
	},
});

/** The files a card shows, by the library's note and their id there: a file added since under a name is another one. */
type AskedFiles = { note: number; files: { id: number; path: string }[] };

/** What a request gives once allowed: of the files its card showed, those at the paths the person left ticked. */
type AllowedFiles = AskedFiles & { picked: string[] };

/**
 * How a request asks the person first, by its tool's name, for the app to hold its calls by: always, and for one call
 * at a time. The card shows the files asked for that the library has, and the person picks them by their paths. `read`
 * gives what is stored, once a call asks.
 */
export function libraryApprovals(read: () => Reader) {
	const rule = {
		atLeast: "ask" as const,
		/** What the library has of the paths asked for, an error for none of them. It gives nothing. */
		prepare: async (args: unknown, { conversation }: { conversation: ConversationId }, context: Context) => {
			const libraries = await librariesOf(read(), conversation, context);
			const files = requestedFiles(libraries, args);
			const note = libraries.family?.note;
			if (files.length === 0 || note === undefined) {
				throw new LibraryError(
					`The family's library has no ${requestedPaths(args).join(", ")}: the index gives its files' paths. A project's files open with ${LIBRARY_OPEN_TOOL}.`,
				);
			}
			const paths = files.map(({ path }) => path);
			const granted = grantedIn((await read().snapshot(Files, conversation, context))?.files ?? []);
			if (files.every(({ file }) => granted.has(`${note}/${file.id}`))) {
				return {
					said: `This conversation may read ${paths.join(", ")} already: open it with ${LIBRARY_OPEN_TOOL}.`,
					failed: false,
				};
			}
			const runs: AskedFiles = { note, files: files.map(({ path, file }) => ({ id: file.id, path })) };
			return { shown: { paths } satisfies LibraryRequestDetails as JsonObject, runs: runs as JsonValue };
		},
		/** The files picked of those shown; `undefined` when none is, which is a no. */
		choose: (runs: JsonValue, choice: JsonValue | undefined) => {
			const asked = runs as AskedFiles;
			const chosen = new Set(pathsIn(choice));
			const picked = asked.files.map(({ path }) => path).filter((path) => chosen.has(path));
			return picked.length === 0
				? undefined
				: { runs: { ...asked, picked } satisfies AllowedFiles as JsonValue, choice: picked };
		},
	};
	return { [LIBRARY_REQUEST_TOOL]: rule };
}

/** Give conversation `api.conversationId` the files allowed, and say which it has, and which it does not and why. */
async function give(
	{ note, files, picked }: AllowedFiles,
	api: ToolExecutionApi,
	context: Context,
): Promise<ToolExecutionResult> {
	const { family } = await librariesOf(api, api.conversationId, context);
	const listed = family?.note === note ? family.data.files : [];
	const found = files.map(({ id, path }) => ({ path, file: listed.find((file) => file.id === id) }));
	const chosen = new Set(picked);
	const given = found.flatMap(({ path, file }) => (file !== undefined && chosen.has(path) ? [{ path, file }] : []));
	await api.commit(
		(tx) =>
			grantFiles(
				tx,
				api.conversationId,
				given.map(({ file }) => grantOf(file, note, "library")),
			),
		context,
	);
	const gone = found.filter(({ file }) => file === undefined).map(({ path }) => path);
	const refused = found.filter(({ path, file }) => file !== undefined && !chosen.has(path)).map(({ path }) => path);
	const lines: string[] = [];
	if (given.length > 0) {
		lines.push(
			`The person allows ${given.map(({ path }) => path).join(", ")} in this conversation: it is in library/ in your directory before your next command.`,
		);
	}
	if (refused.length > 0) {
		lines.push(`They do not allow ${refused.join(", ")}: go on without it.`);
	}
	if (gone.length > 0) {
		lines.push(`The library no longer has ${gone.join(", ")}: go on without it.`);
	}
	return {
		output: [{ type: "text", text: lines.join("\n") }],
		...(gone.length === 0 ? {} : { details: { gone } }),
	};
}

/** The tool that asks for files of the family's library, and gives the conversation the ones allowed. */
const requestFiles = ({ allowed }: Pick<LibraryNeeds, "allowed">) =>
	defineTool({
		name: LIBRARY_REQUEST_TOOL,
		description: [
			"Ask the person to let this conversation read files of the family's library: a card shows them which, and they allow them or not.",
			"Say in a sentence why you need them before you call it. The call waits for their answer, and the files they allowed are then in library/ in your directory.",
			`A project's files need no request: open them with ${LIBRARY_OPEN_TOOL}.`,
		].join(" "),
		parameters: obj(
			{
				paths: arr(str(), { description: PATHS_DESCRIPTION, minItems: 1, maxItems: REQUEST_MAX }),
			},
			{ open: true },
		),
		// Only the model's calls reach the transcript, where the card is: a script's call would ask nobody.
		callers: ["model"],
		// Giving a file again is idempotent: running it twice lists nothing twice.
		replay: "safe",
		execute: async (_args, api, context) => {
			const yes = await allowed(api, context);
			if (yes === undefined) {
				return {
					output: [{ type: "text", text: "Nobody allowed this request, so this conversation got no file." }],
					isError: true,
				};
			}
			return give(yes.runs as AllowedFiles, api, context);
		},
	});

/**
 * The `library` section and the two library tools. Installed only with a sandbox, where the files are read; a
 * conversation started without the library has it removed from its agent.
 */
export function libraryExtension(needs: Pick<LibraryNeeds, "allowed">): Extension {
	return defineExtension({
		name: LIBRARY_EXTENSION,
		sections: [
			section("library", async (input, context) =>
				libraryPrompt(await librariesOf(input.read, input.conversationId, context)),
			),
		],
		tools: [openFiles, requestFiles(needs)],
	});
}

/**
 * Add conversation `id`'s `files` to its project's library inside a commit, when it is in a project: uploads as files
 * of their own, a file the assistant handed over under a name the library has as a new version of it. Returns how many
 * were added. Nothing for a conversation in no project.
 */
export async function collectIntoProject(
	tx: Tx,
	id: ConversationId,
	files: readonly StoredFile[],
	by: Source,
	language?: Language,
): Promise<number> {
	const thread = await tx.doc(Thread, id);
	const kept = files.filter((file) => file.origin === "upload" || file.origin === "artifact");
	if (thread.project === undefined || kept.length === 0) {
		return 0;
	}
	const project = projectNote(notesFor(await tx.doc(Notes), audienceOf(thread)), thread.project);
	if (project === undefined) {
		return 0;
	}
	let added = 0;
	await writeLibrary(tx, project.id, (stored) => {
		let data: LibraryData = stored;
		for (const file of kept) {
			const result = addToLibrary(
				data,
				{ sha: file.sha, name: cleanName(file.name), size: file.size, type: file.type },
				by,
				file.origin === "artifact" ? "version" : "separate",
				language,
			);
			if (result.changed) {
				data = result.data;
				added += 1;
			}
		}
		return data;
	});
	return added;
}
