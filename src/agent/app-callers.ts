// Whom the family's apps act as in a conversation, and what a conversation that makes an app is given: both go by whose
// it is, whether it is shared, and whose turn it answers.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import { APPS_SERVICE } from "../i18n.ts";
import type { FamilyApps } from "./apps.ts";
import { CREATING_APPS_SKILL, FAMILY_LOGIN, stringArgument } from "./apps-model.ts";
import { APP_BUILD_TOOL, APPS_BUILDER_EXTENSION, FAMILY_APPS, isBuilderTool } from "./apps-service.ts";
import { type AppsCaller, FAMILY_CALLER } from "./cliquet-accounts.ts";
import type { ConnectorHost } from "./connector-host.ts";
import { Allowed, type Connectors } from "./connectors.ts";
import type { Conversations } from "./conversations.ts";
import { mcpToolName } from "./mcp.ts";
import { modeIn } from "./modes.ts";
import type { SkillBrings } from "./skills.ts";
import { threadOwner } from "./threads.ts";

const context = BACKGROUND_CONTEXT;

/** What every refusal to make an app reminds the model of: the family knows the service as "the apps". */
const SAY_THE_APPS = `Speak of "the apps" to the person, never of ${APPS_SERVICE}.`;
/** What the model reads when the person whose turn it is may not build apps. */
const MAY_NOT_BUILD =
	"The administrator turned building apps off for the person asking, so no app can be made or changed for them: tell them the administrator can turn it back on.";

/**
 * What the model reads when a private conversation's builder call names `app`, `family/<name>`, which the family has
 * not.
 */
const noFamilyApp = (app: string) =>
	`The family has no app ${app} to change, as the family's apps read now, so nothing was done. To change one of the family's apps, name it as list_apps lists it. A new app made in this private conversation is the person's own: name it alone, with no "${FAMILY_LOGIN}/" before it.`;
/** What the model reads when the family's apps could not be read to tell whether they have `app`, `family/<name>`. */
const familyAppsUnread = (app: string) =>
	`The family's apps could not be read just now to tell whether ${app} is one of them, so nothing was done: try again in a moment, with the same name.`;

/**
 * That nobody may make a call: what the model reads, and why. The person may not build (`barred`), or the call names an
 * app the family has not (`noApp`), or one it cannot be told now whether the family has (`unread`), which a later try
 * may find.
 */
export type AppsRefusal = { refused: string; why: "barred" | "noApp" | "unread" };

type AppCallersDeps = {
	conversations: Pick<Conversations, "threadOf" | "turnPersonOf">;
	host: Pick<ConnectorHost, "appsService" | "state">;
	/** Sets the extensions of a conversation's agent, inside a commit (`connectors.ts`). */
	select: Connectors["select"];
	/** Whether a call works on one of the family's account's apps (`apps-lists.ts`). */
	familyDraft: FamilyApps["familyDraft"];
	/** Whether the owner lets a person build apps. */
	mayBuild(person: string): Promise<boolean>;
};

export function appCallers(deps: AppCallersDeps) {
	const { host, select, mayBuild } = deps;
	const { threadOf, turnPersonOf } = deps.conversations;

	/**
	 * Whom a call of the family's apps service's tool `tool` with `args` in conversation `id` acts as
	 * (`cliquet-accounts.ts`): in a private conversation, its person, as themselves, but the family's account to change
	 * one of the family's account's apps, named `family/<name>`, so the family's app stays the family's; in a shared one,
	 * the person whose turn it is, limited to the family's group, but the family's account to build or change an app, so
	 * it is the family's. The builder's tools go only for a person who may build.
	 */
	async function callerOf(id: ConversationId, tool: string, args: unknown): Promise<AppsCaller | AppsRefusal> {
		const [thread, person] = await Promise.all([threadOf(id), turnPersonOf(id)]);
		const builds = isBuilderTool(tool);
		if (builds && !(await mayBuild(person))) {
			return { refused: MAY_NOT_BUILD, why: "barred" };
		}
		if (thread.shared === true) {
			return builds ? FAMILY_CALLER : { person, scope: "family" };
		}
		const family = await deps.familyDraft(tool, args);
		if (family === undefined) {
			return { person, scope: "own" };
		}
		if (family === true) {
			return FAMILY_CALLER;
		}
		const app = stringArgument(args, "app") ?? "";
		return family === null
			? { refused: familyAppsUnread(app), why: "unread" }
			: { refused: noFamilyApp(app), why: "noApp" };
	}

	/**
	 * What loading skill `name` brings into its conversation: making an app brings the family's builder's tools there,
	 * from the model's next request, while the family's apps service is on in it; in a scheduled run, with nobody
	 * watching, it brings nothing, and the model only proposes the app.
	 */
	async function brings(name: string, api: Parameters<SkillBrings>[1]): Promise<string | undefined> {
		if (name !== CREATING_APPS_SKILL) {
			return undefined;
		}
		const id = api.conversationId;
		const thread = await threadOf(id);
		if (thread.schedule !== undefined) {
			return "This conversation is a scheduled run, with nobody watching: make no app here. Say in your answer which app you would make, and what for; a person makes it from a conversation.";
		}
		const service = host.appsService();
		const build = mcpToolName(FAMILY_APPS, APP_BUILD_TOOL);
		// A build_app the owner set to Never is never offered: no app can be made, as with an account that may not build.
		const offered = service !== undefined && modeIn(host.state(), build) !== "never";
		if (service?.builds === true && !offered) {
			return `The administrator turned ${APPS_SERVICE}'s build_app off on the connectors page, so no app can be made now: tell the person the administrator can turn it back on there. ${SAY_THE_APPS}`;
		}
		if (service === undefined) {
			return `${APPS_SERVICE} cannot be reached now, so no app can be made: tell the person the apps can't be reached, and to try again later. ${SAY_THE_APPS}`;
		}
		if (!service.builds) {
			return `${APPS_SERVICE} refuses to let the family's account build, so no app can be made now: tell the person the administrator should check the apps' setup. ${SAY_THE_APPS}`;
		}
		if (!(await mayBuild(await turnPersonOf(id)))) {
			return MAY_NOT_BUILD;
		}
		const owner = threadOwner(thread);
		await api.commit(async (tx) => {
			const doc = await tx.doc(Allowed, id);
			doc.brought = [...new Set([...(doc.brought ?? []), APPS_BUILDER_EXTENSION])];
			await select(tx, id, new Map(), owner);
		}, context);
		return `The builder's tools, such as ${build}, are in this conversation from your next step.`;
	}

	return { callerOf, brings };
}
