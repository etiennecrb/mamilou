// What loading the skill about making apps brings to its conversation: the family's builder's tools, or why no app can
// be made there now.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { APPS_SERVICE } from "../../i18n.ts";
import { mcpToolName } from "../../shared/mcp-names.ts";
import { modeIn } from "../approvals/modes.ts";
import type { ConnectorHost } from "../connectors/connector-host.ts";
import { Allowed } from "../connectors/connector-model.ts";
import type { Connectors } from "../connectors/connectors.ts";
import type { Conversations } from "../conversations/conversations.ts";
import { threadOwner } from "../conversations/threads.ts";
import { type AppsCallers, MAY_NOT_BUILD } from "./apps-callers.ts";
import { CREATING_APPS_SKILL } from "./apps-model.ts";
import { APP_BUILD_TOOL, APPS_BUILDER_EXTENSION, FAMILY_APPS } from "./apps-service.ts";

const context = BACKGROUND_CONTEXT;

/** What every refusal to make an app reminds the model of: the family knows the service as "the apps". */
const SAY_THE_APPS = `Speak of "the apps" to the person, never of ${APPS_SERVICE}.`;

type MakingAppsDeps = {
	conversations: Pick<Conversations, "threadOf" | "turnPersonOf">;
	host: Pick<ConnectorHost, "appsService" | "state">;
	/** Sets the extensions of a conversation's agent, inside a commit (`connectors.ts`). */
	select: Connectors["select"];
	mayBuild: AppsCallers["mayBuild"];
};

/** What loading a skill brings into the conversation it is loaded in, as a line the model reads; `undefined` is nothing. */
type Brings = (skill: { name: string }, api: ToolExecutionApi) => Promise<string | undefined>;

/**
 * What loading a skill brings into its conversation: the one about making apps brings the family's builder's tools
 * there, from the model's next request, while the family's apps service is on in it; in a routine's run, with nobody
 * watching, it brings nothing, and the model only proposes the app.
 */
export function makingApps({ conversations, host, select, mayBuild }: MakingAppsDeps): Brings {
	return async (skill, api) => {
		if (skill.name !== CREATING_APPS_SKILL) {
			return undefined;
		}
		const id = api.conversationId;
		const thread = await conversations.threadOf(id);
		if (thread.routine !== undefined) {
			return "This conversation is a scheduled run, with nobody watching: make no app here. Say in your answer which app you would make, and what for; a person makes it from a conversation.";
		}
		const service = host.appsService();
		if (service === undefined) {
			return `${APPS_SERVICE} cannot be reached now, so no app can be made: tell the person the apps can't be reached, and to try again later. ${SAY_THE_APPS}`;
		}
		if (!service.builds) {
			return `${APPS_SERVICE} refuses to let the family's account build, so no app can be made now: tell the person the administrator should check the apps' setup. ${SAY_THE_APPS}`;
		}
		// A build_app the owner set to Never is never offered.
		const build = mcpToolName(FAMILY_APPS, APP_BUILD_TOOL);
		if (modeIn(host.state(), build) === "never") {
			return `The administrator turned ${APPS_SERVICE}'s build_app off on the connectors page, so no app can be made now: tell the person the administrator can turn it back on there. ${SAY_THE_APPS}`;
		}
		if (!(await mayBuild(await conversations.turnPersonOf(id)))) {
			return MAY_NOT_BUILD;
		}
		const owner = threadOwner(thread);
		await api.commit(async (tx) => {
			const doc = await tx.doc(Allowed, id);
			doc.brought = [...new Set([...(doc.brought ?? []), APPS_BUILDER_EXTENSION])];
			await select(tx, id, new Map(), owner);
		}, context);
		return `The builder's tools, such as ${build}, are in this conversation from your next step.`;
	};
}
