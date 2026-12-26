// The app's own extensions, installed once at the start as the deployment is set up: with a sandbox or without one,
// with a key to draw maps, with a Cliquet of its own. The connectors' come and go while the app runs
// (`connector-host.ts`).

import { createRegistry, type Extension } from "@earendil-works/pi-durable";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import type { config } from "../config.ts";
import { appsExtension } from "../extensions/cliquet-apps/apps-prompt.ts";
import { APPS_EXTENSION, FAMILY_APPS } from "../extensions/cliquet-apps/apps-service.ts";
import { conversationSearchExtension } from "../extensions/conversations/conversation-search.ts";
import { ASSETS_DIR, keepAsset } from "../extensions/conversations/files.ts";
import { audienceOf, threadOwner, threadState } from "../extensions/conversations/threads.ts";
import { commonsExtension } from "../extensions/images/commons.ts";
import type { LibraryNeeds } from "../extensions/library/library-needs.ts";
import { libraryExtension } from "../extensions/library/library-tools.ts";
import { mapExtension } from "../extensions/maps/map.ts";
import { notesExtension } from "../extensions/notes/note-tools.ts";
import { notificationsExtension } from "../extensions/notifications/push.ts";
import { peopleExtension } from "../extensions/people/people-prompt.ts";
import { planExtension } from "../extensions/plan/plan.ts";
import { questionsExtension } from "../extensions/questions/ask.ts";
import type { RoutineChanges } from "../extensions/routines/routine-changes.ts";
import { routinesExtension } from "../extensions/routines/routine-tools.ts";
import type { RoutinesNeeds } from "../extensions/routines/routines-needs.ts";
import { SANDBOX_SKILLS_DIR } from "../extensions/sandbox/sandbox.ts";
import { workspaceExtension } from "../extensions/sandbox/workspace.ts";
import { type Skill, type SkillsNeeds, skillsExtension } from "../extensions/skills/skills.ts";
import { limitsExtension } from "../extensions/usage/caps.ts";
import type { UsageNeeds } from "../extensions/usage/usage-needs.ts";
import { APPS_SERVICE, withAssistant } from "../i18n.ts";
import type { FileStore } from "../shared/file-store.ts";
import { appsConversation } from "./cliquet-apps-needs.ts";
import { ownTurn } from "./conversations-needs.ts";
import { notesNeeds } from "./notes-needs.ts";
import { assistantExtension } from "./tools.ts";
import { workspaceNeeds } from "./workspace-files.ts";

type AppExtensionsDeps = {
	settings: Pick<typeof config, "timeZone" | "googleMapsEmbedKey" | "wikimediaContact">;
	store: FileStore;
	/** Whether there is a sandbox to run commands in. */
	computer: boolean;
	/** Whether the deployment has a Cliquet of its own, which the family's apps come from. */
	familyApps: boolean;
	/** The skills conversations are offered. */
	skills: readonly Skill[];
	/** What the routines need (`routines-needs.ts`). */
	routines: RoutinesNeeds;
	/** The tasks of the routines' clocks and runs (`routine-clock.ts`). */
	routineTasks: Extension["tasks"];
	/** What the library needs (`library-needs.ts`). */
	library: LibraryNeeds;
	/** What the family's limits need (`usage-needs.ts`). */
	usage: UsageNeeds;
	/** What the extensions read once the Harness is open: when a prompt is built, or a tool runs. */
	later: {
		/** Whether any connector is installed. */
		connectors(): boolean;
		/** Whether the family's apps service answers, and its tools are installed. */
		appsInstalled(): boolean;
		/** What a routine's call does once it was allowed (`routine-changes.ts`). */
		carryOut: RoutineChanges["carryOut"];
		/** What loading a skill brings to its conversation (`apps-making.ts`). */
		brings: SkillsNeeds["brings"];
		/** What the search of past conversations reads. */
		search: Parameters<typeof conversationSearchExtension>[0];
	};
};

/**
 * Install the app's extensions in a new registry. A new conversation has those of `head` and `tail`, the connectors'
 * between them, and with a connector its `extras`.
 */
export function appExtensions(deps: AppExtensionsDeps) {
	const { settings, store, computer, familyApps, skills, routineTasks, usage, later } = deps;
	const { timeZone } = settings;
	const registry = createRegistry();
	const install = (extension: Extension): Extension => {
		registry.install(extension);
		return extension;
	};

	// What it says of the web, maps and the calendar follows each conversation's extensions (`tools.ts`).
	const assistant = install(assistantExtension({ timeZone, computer, connectors: later.connectors }));
	const questions = install(questionsExtension({ joinsTurn: ownTurn }));
	const plan = install(planExtension());
	const people = install(
		peopleExtension({
			conversationFor: async (read, id, context) => {
				const thread = await threadState(read, id, context);
				return { audience: audienceOf(thread), owner: threadOwner(thread) };
			},
		}),
	);
	// Notes and routines need nothing but their documents, so every conversation has them, with or without a sandbox.
	const notes = install(notesExtension(notesNeeds));
	const search = install(conversationSearchExtension(later.search));
	const routines = install(routinesExtension(deps.routines, { tasks: routineTasks, carryOut: later.carryOut }));
	// The family's limits, which keep an input from the model once a cap is reached (`caps.ts`).
	const limits = install(limitsExtension(usage));
	const head = [assistant, questions, plan, people, notes, search, routines, limits];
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
		extras[FAMILY_APPS] = [
			install(
				appsExtension({
					serviceName: APPS_SERVICE,
					conversationIn: async (read, id, context) => appsConversation(await threadState(read, id, context)),
					installed: later.appsInstalled,
				}),
			),
		];
	}

	// Pictures from Wikimedia Commons need no key: they are always there, and come into the workspace as assets. Saving
	// one only for a document needs the workspace.
	const tail: Extension[] = [
		install(
			commonsExtension({
				folder: computer ? ASSETS_DIR : undefined,
				contact: settings.wikimediaContact,
				fetch,
				keep: (api, bytes, name, context) => keepAsset(store, api, context, bytes, name),
			}),
		),
	];
	let library: Extension | undefined;
	if (computer) {
		// `read`, `write`, `edit` and `bash` exist only with a sandbox to run them in (`sandbox.ts`); without one there is
		// no environment, and they would only fail with "No execution environment is configured". Without an image
		// processor: the app decodes no image, `read` gets them shrunk in the sandbox (`image-copy.ts`).
		tail.push(install(createCodingTools()));
		// `create_artifact` and the copying of attachments into the workspace go with them.
		tail.push(install(workspaceExtension(workspaceNeeds(store))));
		// The libraries are read in the sandbox, so they exist only with one (`library.ts`); a chat started without the
		// library removes this extension from its agent.
		library = install(libraryExtension(deps.library));
		tail.push(library);
	}
	if (skills.length > 0) {
		tail.push(
			install(
				skillsExtension(skills, {
					computer,
					directory: SANDBOX_SKILLS_DIR,
					hasApps: (agent) => agent.extensions.some((extension) => extension.name === APPS_EXTENSION),
					withAssistant,
					brings: later.brings,
				}),
			),
		);
	}
	return { registry, head, tail, extras, library };
}
