// The app's own extensions, installed once at the start as the deployment is set up: with a sandbox or without one,
// with a key to draw maps, with a Cliquet of its own. The connectors' come and go while the app runs
// (`connector-host.ts`).

import { type ConversationId, createRegistry, type Extension } from "@earendil-works/pi-durable";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import type { config } from "../config.ts";
import { appsExtension } from "./apps-prompt.ts";
import { FAMILY_APPS } from "./apps-service.ts";
import { questionsExtension } from "./ask.ts";
import { limitsExtension } from "./caps.ts";
import { commonsExtension } from "./commons.ts";
import { conversationSearchExtension } from "./conversation-search.ts";
import type { FileStore } from "./file-store.ts";
import { libraryExtension } from "./library-tools.ts";
import { mapExtension } from "./map.ts";
import { notesExtension } from "./note-tools.ts";
import { peopleExtension } from "./people-prompt.ts";
import { planExtension } from "./plan.ts";
import { notificationsExtension } from "./push.ts";
import { schedulesExtension } from "./schedule-tools.ts";
import { type Skill, type SkillBrings, skillsExtension } from "./skills.ts";
import { assistantExtension } from "./tools.ts";
import { workspaceExtension } from "./workspace.ts";

type AppExtensionsDeps = {
	settings: Pick<typeof config, "timeZone" | "ownerEmail" | "googleMapsEmbedKey" | "wikimediaContact">;
	store: FileStore;
	/** The Harness clock. */
	now(): number;
	/** Whether there is a sandbox to run commands in. */
	computer: boolean;
	/** Whether the deployment has a Cliquet of its own, which the family's apps come from. */
	familyApps: boolean;
	/** The skills conversations are offered. */
	skills: readonly Skill[];
	/** The tasks of the schedules' clocks and runs (`clocks.ts`). */
	scheduleTasks: Extension["tasks"];
	/** What the extensions read once the Harness is open: when a prompt is built, or a tool runs. */
	later: {
		/** Whether any connector is installed. */
		connectors(): boolean;
		/** Whether the family's apps service answers, and its tools are installed. */
		appsInstalled(): boolean;
		/** Whether a conversation waits on the person's answer to a card (`answer-watch.ts`). */
		waitsOnAnswer(conversation: ConversationId): Promise<boolean>;
		/** What loading a skill brings to its conversation (`apps-making.ts`). */
		brings: SkillBrings;
		/** What the search of past conversations reads. */
		search: Parameters<typeof conversationSearchExtension>[0];
	};
};

/**
 * Install the app's extensions in a new registry. A new conversation has those of `head` and `tail`, the connectors'
 * between them, and with a connector its `extras`.
 */
export function appExtensions(deps: AppExtensionsDeps) {
	const { settings, store, now, computer, familyApps, skills, scheduleTasks, later } = deps;
	const { timeZone } = settings;
	const registry = createRegistry();
	const install = (extension: Extension): Extension => {
		registry.install(extension);
		return extension;
	};

	// What it says of the web, maps and the calendar follows each conversation's extensions (`tools.ts`).
	const assistant = install(assistantExtension({ timeZone, computer, connectors: later.connectors }));
	const questions = install(questionsExtension());
	const plan = install(planExtension());
	const people = install(peopleExtension());
	// Notes and schedules need nothing but their documents, so every conversation has them, with or without a sandbox.
	const notes = install(notesExtension());
	const search = install(conversationSearchExtension(later.search));
	const schedules = install(
		schedulesExtension({ timeZone, now, waitsOnAnswer: later.waitsOnAnswer, tasks: scheduleTasks }),
	);
	// The family's limits, which keep an input from the model once a cap is reached (`caps.ts`).
	const limits = install(limitsExtension({ owner: settings.ownerEmail, timeZone }));
	const head = [assistant, questions, plan, people, notes, search, schedules, limits];
	// No conversation has it: it only names what is stored.
	install(notificationsExtension());

	const extras: Record<string, Extension[]> = {};
	// `show_map` only exists with a key for the page to draw the map with. It goes with the Maps connector.
	if (settings.googleMapsEmbedKey !== undefined) {
		extras.maps = [install(mapExtension())];
	}
	// The prompt's section on the family's apps goes with their connector, there only with a Cliquet of the deployment's;
	// while its tools are not installed, it says only that the apps can't be reached.
	if (familyApps) {
		extras[FAMILY_APPS] = [install(appsExtension(later.appsInstalled))];
	}

	// Pictures from Wikimedia Commons need no key: they are always there, and come into the workspace as assets. Saving
	// one only for a document needs the workspace.
	const tail: Extension[] = [install(commonsExtension(store, { computer, contact: settings.wikimediaContact }))];
	let library: Extension | undefined;
	if (computer) {
		// `read`, `write`, `edit` and `bash` exist only with a sandbox to run them in (`sandbox.ts`); without one there is
		// no environment, and they would only fail with "No execution environment is configured". Without an image
		// processor: the app decodes no image, `read` gets them shrunk in the sandbox (`image-copy.ts`).
		tail.push(install(createCodingTools()));
		// `create_artifact` and the copying of attachments into the workspace go with them.
		tail.push(install(workspaceExtension(store)));
		// The libraries are read in the sandbox, so they exist only with one (`library.ts`); a chat started without the
		// library removes this extension from its agent.
		library = install(libraryExtension());
		tail.push(library);
	}
	if (skills.length > 0) {
		tail.push(install(skillsExtension(skills, { computer, brings: later.brings })));
	}
	return { registry, head, tail, extras, library };
}
