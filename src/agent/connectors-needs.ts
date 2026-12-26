// What the app gives the connectors (`ConnectorsNeeds`): its own connectors and extensions, who allows a tool's calls,
// whose a conversation is, and, with the faux model, the faux servers in place of the network.

import type { Context } from "@earendil-works/chord/context";
import type { Extension, Harness } from "@earendil-works/pi-durable";
import type { McpFetch } from "@earendil-works/pi-mcp";
import type { ownersModes } from "../extensions/approvals/modes.ts";
import { turnedOff } from "../extensions/approvals/modes.ts";
import { builderGiven } from "../extensions/cliquet-apps/apps-builder.ts";
import { ACCESS_TOOLS } from "../extensions/cliquet-apps/apps-service.ts";
import type { ConnectorsNeeds } from "../extensions/connectors/connectors-needs.ts";
import type { Conversations } from "../extensions/conversations/conversations.ts";
import { audienceOf, Thread, threadOwner } from "../extensions/conversations/threads.ts";
import { RUN_TOOLS } from "../extensions/routines/routines.ts";
import { assistantName } from "../i18n.ts";
import { publicFetch } from "../shared/address.ts";
import { builtInConnectors, type ConnectorKeys } from "./built-in-connectors.ts";
import { reviewKeeper } from "./connector-modes.ts";
import { fauxApps } from "./dev-apps.ts";
import { DEV_KEY_ADDRESS, DEV_MCP_ADDRESS, DEV_SIGN_IN_ADDRESS, devKeyFetch, devMcpConnection } from "./dev-mcp.ts";
import type { FamilyCalendar } from "./family-calendar.ts";
import type { toolNamer } from "./tool-labels.ts";

type ConnectorsNeedsDeps = Pick<ConnectorsNeeds, "head" | "tail" | "extras" | "approvals" | "personOf" | "tidy"> & {
	context: Context;
	/** The deployment's keys. */
	keys: ConnectorKeys;
	/** Whether the deployment has a family calendar of its own. */
	calendarDeployed: boolean;
	calendar: FamilyCalendar;
	modes: ReturnType<typeof ownersModes>;
	naming: Pick<ReturnType<typeof toolNamer>, "labels" | "name">;
	/** Whether the faux addresses reach the faux servers, as with the faux model. */
	faux: boolean;
	/** The faux authorization server, which the faux address of a sign-in reaches; none for the network. */
	devSignIn: McpFetch | undefined;
	/** What is open only once the extensions are made: nothing here is asked for before. */
	later: { harness(): Harness; conversations(): Pick<Conversations, "threadOf" | "readThread"> };
};

export function connectorsNeeds({
	head,
	tail,
	extras,
	approvals,
	personOf,
	tidy,
	context,
	keys,
	calendarDeployed,
	calendar,
	modes,
	naming,
	faux,
	devSignIn,
	later,
}: ConnectorsNeedsDeps): ConnectorsNeeds {
	return {
		builtIn: builtInConnectors({ keys, calendar: calendarDeployed, builderGiven }),
		head,
		tail,
		extras,
		approvals,
		readModes: () => modes.read(later.harness(), context),
		// The tools of a routine's run, which its conversation alone is offered.
		modeless: RUN_TOOLS,
		buildAccount: (_id, typed): Extension | undefined => calendar.build(typed),
		isAccount: (_id, value) => calendar.isAccount(value),
		setLabel: (name, label) => {
			if (label === undefined) {
				delete naming.labels[name];
			} else {
				naming.labels[name] = { en: label, fr: label };
			}
		},
		nameTools: naming.name,
		clientName: assistantName,
		handsOutAccess: (tool) => ACCESS_TOOLS.has(tool),
		offered: (name) => modes.mode(name) !== "never",
		turnedOff,
		keepReview: reviewKeeper(later.harness, context),
		audienceOf: async (id, reader) => {
			const { threadOf, readThread } = later.conversations();
			const thread = reader === undefined ? await threadOf(id) : await readThread(id, reader);
			return { owner: threadOwner(thread), shared: !("person" in audienceOf(thread)) };
		},
		isShared: async (tx, id) => !("person" in audienceOf(await tx.doc(Thread, id))),
		personOf,
		// With the faux model, the faux addresses reach the faux MCP servers (`dev-mcp.ts`), never the network: the ones
		// that take each person's sign-in or key through a `fetch` of their own, which hears the headers.
		connectionFor: (address) => {
			if (!faux) {
				return undefined;
			}
			return address === DEV_MCP_ADDRESS ? async () => devMcpConnection() : fauxApps.connectionFor(address);
		},
		fetchFor: (address) =>
			faux && (address === DEV_KEY_ADDRESS || address === DEV_SIGN_IN_ADDRESS) ? devKeyFetch() : undefined,
		signInFetchFor: (address) => (devSignIn !== undefined && address === DEV_SIGN_IN_ADDRESS ? devSignIn : publicFetch),
		tidy,
	};
}
