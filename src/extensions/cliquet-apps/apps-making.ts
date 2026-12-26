// What loading the skill about making apps brings to its conversation: the family's builder's tools, or why no app can
// be made there now.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { mcpToolName } from "../../shared/mcp-names.ts";
import { giveBuilder } from "./apps-builder.ts";
import { type AppsCallers, MAY_NOT_BUILD } from "./apps-callers.ts";
import type { AppsListing } from "./apps-listing.ts";
import { CREATING_APPS_SKILL } from "./apps-model.ts";
import { APP_BUILD_TOOL, FAMILY_APPS } from "./apps-service.ts";
import type { CliquetAppsNeeds } from "./cliquet-apps-needs.ts";

const context = BACKGROUND_CONTEXT;

/** What every refusal to make an app reminds the model of: the family knows the service as "the apps". */
const sayTheApps = (service: string) => `Speak of "the apps" to the person, never of ${service}.`;

type MakingAppsDeps = Pick<CliquetAppsNeeds, "serviceName" | "conversationOf" | "turnPersonOf" | "isOff" | "follow"> & {
	/** The family's apps service as installed now. */
	service: AppsListing["service"];
	mayBuild: AppsCallers["mayBuild"];
};

/** What loading a skill brings into the conversation it is loaded in, as a line the model reads; `undefined` is nothing. */
type Brings = (skill: { name: string }, api: ToolExecutionApi) => Promise<string | undefined>;

/**
 * What loading a skill brings into its conversation: the one about making apps brings the family's builder's tools
 * there, from the model's next request, while the family's apps service is on in it; in a routine's run, with nobody
 * watching, it brings nothing, and the model only proposes the app.
 */
export function makingApps(deps: MakingAppsDeps): Brings {
	const { serviceName: name } = deps;
	const sayApps = sayTheApps(name);
	return async (skill, api) => {
		if (skill.name !== CREATING_APPS_SKILL) {
			return undefined;
		}
		const id = api.conversationId;
		const { owner, scheduled } = await deps.conversationOf(id);
		if (scheduled) {
			return "This conversation is a scheduled run, with nobody watching: make no app here. Say in your answer which app you would make, and what for; a person makes it from a conversation.";
		}
		const service = deps.service();
		if (service === undefined) {
			return `${name} cannot be reached now, so no app can be made: tell the person the apps can't be reached, and to try again later. ${sayApps}`;
		}
		if (!service.builds) {
			return `${name} refuses to let the family's account build, so no app can be made now: tell the person the administrator should check the apps' setup. ${sayApps}`;
		}
		// A build_app the owner set to Never is never offered.
		const build = mcpToolName(FAMILY_APPS, APP_BUILD_TOOL);
		if (deps.isOff(build)) {
			return `The administrator turned ${name}'s build_app off on the connectors page, so no app can be made now: tell the person the administrator can turn it back on there. ${sayApps}`;
		}
		if (!(await deps.mayBuild(await deps.turnPersonOf(id)))) {
			return MAY_NOT_BUILD;
		}
		await api.commit(async (tx) => {
			await giveBuilder(tx, id);
			await deps.follow(tx, id, owner);
		}, context);
		return `The builder's tools, such as ${build}, are in this conversation from your next step.`;
	};
}
