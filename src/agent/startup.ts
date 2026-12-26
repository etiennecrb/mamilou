// What a start does before the runs the last stop cut short go on: it opens the sandbox, arms the clocks, sets every
// conversation right, and removes the stored files nothing lists.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type ConversationId, type Harness, LiveDoc, type TaskRecord, type Tx } from "@earendil-works/pi-durable";
import type { SandboxConfig } from "../config.ts";
import type { Connectors } from "../extensions/connectors/connectors.ts";
import type { Conversations } from "../extensions/conversations/conversations.ts";
import { Files } from "../extensions/conversations/files.ts";
import type { modelChoices } from "../extensions/conversations/model-choice.ts";
import { Thread } from "../extensions/conversations/threads.ts";
import type { jobClocks } from "../extensions/jobs/clocks.ts";
import { emptyLibrary, holdsOtherProject, Library, libraryShas } from "../extensions/library/library.ts";
import { readNotes } from "../extensions/notes/notes.ts";
import { People } from "../extensions/people/people.ts";
import { type Sandbox, type SandboxOptions, sandboxForgotten } from "../extensions/sandbox/sandbox.ts";
import { openDockerSandbox } from "../extensions/sandbox/sandbox-docker.ts";
import { openSpriteSandbox } from "../extensions/sandbox/sandbox-sprite.ts";
import { type Skill, sandboxFiles } from "../extensions/skills/skills.ts";
import type { Ledger } from "../extensions/usage/usage.ts";
import type { FileStore } from "../shared/file-store.ts";
import { everyItem } from "../shared/scan.ts";
import { dropOtherProjects, givenAmong } from "./library-needs.ts";

const context = BACKGROUND_CONTEXT;

type SandboxAtStart = {
	harness: Harness;
	/** Where it runs (`config.ts`). */
	settings: SandboxConfig;
	/** The database's owner ID, and the erased conversations still to remove from it (`sandboxState`). */
	owner: string;
	forget: readonly ConversationId[];
	skills: readonly Skill[];
};

/** The sandbox `settings` say, which removes the erased conversations it still has, and gets every skill's files. */
export function openSandbox({ harness, settings, owner, forget, skills }: SandboxAtStart): Sandbox {
	const options: SandboxOptions = {
		owner,
		forget,
		skills: sandboxFiles(skills),
		onForgotten: (removed) => {
			sandboxForgotten(harness, removed, context).catch((error) =>
				console.error("sandbox: removed conversations not recorded; the next start removes them again", error),
			);
		},
	};
	const sandbox =
		settings.kind === "sprite"
			? openSpriteSandbox({ ...settings, ...options })
			: openDockerSandbox({ ...settings, ...options });
	if (forget.length > 0) {
		// Not awaited: the start never waits on the sandbox or fails because of it. The next command or start tries again.
		sandbox
			.prepare()
			.catch((error) =>
				console.error(
					`sandbox: ${forget.length} erased conversation(s) still in ${settings.kind} ${settings.name}; the next command or start tries again`,
					error,
				),
			);
	}
	return sandbox;
}

/** An extension's clocks at a start: they see every task of the app's own conversation, then those missing are armed. */
type Clocks = {
	starting: () => {
		see: (task: TaskRecord<unknown, unknown, unknown>) => void;
		arm: (tx: Tx) => Promise<void>;
	};
};

/**
 * At every start, before `resume()`: make the app's own conversation the first time, then give a clock to every job and
 * every running routine that lacks one, in one commit.
 */
export async function startClocks(
	harness: Harness,
	jobs: Clocks & Pick<ReturnType<typeof jobClocks>, "openHome">,
	routines: Clocks,
): Promise<void> {
	// Its own commit: a transaction reads no table after writing one.
	const conversationId = await jobs.openHome(harness, context);
	await harness.commit(async (tx) => {
		const clocks = [jobs.starting(), routines.starting()];
		for await (const task of everyItem((cursor, limit) => tx.scanTasks({ conversationId }, limit, cursor))) {
			for (const { see } of clocks) {
				see(task);
			}
		}
		for (const { arm } of clocks) {
			await arm(tx);
		}
	}, context);
}

type ConversationsAtStart = {
	harness: Harness;
	conversations: Pick<Conversations, "allConversations">;
	models: Pick<ReturnType<typeof modelChoices>, "atStart">;
	connectors: Pick<Connectors, "sync">;
	costs: Pick<Ledger, "catchUp">;
};

/**
 * Set every conversation right for this start: its model, its connectors, its files and what it spent. Returns the
 * stored files they list, by hash, for `sweepFiles` to keep.
 */
export async function readyConversations(deps: ConversationsAtStart): Promise<Set<string>> {
	const { harness, conversations, models, connectors, costs } = deps;
	const listed = new Set<string>();
	for (const { id } of await conversations.allConversations()) {
		// Conversations store their model. Each is set again at every start from its entry of MODELS, kept by name, so a
		// change to MODELS reaches it, and one whose entry left MODELS runs on `default`.
		const conversation = await harness.conversation(id, context);
		await conversation?.configure(await models.atStart(id), context);
		// A run left unfinished goes on without a message to choose its connectors: chosen again here, so its next steps
		// have the search of the added ones' tools (`tool-search.ts`), which a run begun before there was one lacks.
		if ((await harness.snapshot(LiveDoc, id, context))?.run !== undefined) {
			await connectors.sync(id);
		}
		// A conversation that left a project before leaving took its files with it (`dropOtherProjects`) loses them now.
		const files = (await harness.snapshot(Files, id, context))?.files ?? [];
		const project = (await harness.snapshot(Thread, id, context))?.project;
		if (holdsOtherProject(givenAmong(files), project)) {
			await harness.commit((tx) => dropOtherProjects(tx, id, project), context);
		}
		for (const file of files) {
			listed.add(file.sha);
		}
		// What a crash left uncounted, and a conversation from before the ledger counted from now.
		await costs.catchUp(id);
	}
	return listed;
}

type FilesAtStart = {
	harness: Harness;
	store: FileStore;
	/** The files conversations list, by hash. */
	listed: ReadonlySet<string>;
	/** The screens' pages read from the family's apps service, kept by their hash. */
	renderers: readonly string[];
};

/**
 * Remove the stored files nothing lists: those of the threads the purge erased, and uploads never sent. Resolves once
 * it knows which those are: the start does not wait on a disk walk.
 */
export async function sweepFiles({ harness, store, listed, renderers }: FilesAtStart): Promise<void> {
	const kept = new Set([...listed, ...renderers]);
	// The libraries' files, earlier versions included, with or without a sandbox to read them: a deployment that goes
	// without one for a while keeps them.
	for (const note of (await readNotes(harness, context)).notes) {
		for (const sha of libraryShas((await harness.snapshot(Library, String(note.id), context)) ?? emptyLibrary())) {
			kept.add(sha);
		}
	}
	// The people's pictures.
	for (const sha of Object.values((await harness.snapshot(People, context))?.pictures ?? {})) {
		kept.add(sha);
	}
	store
		.sweep(kept)
		.then((removed) => {
			if (removed > 0) {
				console.log(`removed ${removed} stored file(s) no conversation lists`);
			}
		})
		.catch((error) => console.error("removing unlisted files failed; the next start tries again", error));
}
