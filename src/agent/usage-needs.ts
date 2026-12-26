// What the app gives the ledger and its limits (`UsageNeeds`): the people's names, a way to the owner's devices, and
// how a conversation says who pays for a run, ends one, and keeps what a limit withheld.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { EntryRecord, Harness } from "@earendil-works/pi-durable";
import { failedCalls, firstMessage } from "../extensions/conversations/steps.ts";
import { Thread, threadOwner, threadState } from "../extensions/conversations/threads.ts";
import { noteCeiling, withdrawQueued } from "../extensions/conversations/withholding.ts";
import { type notifier, Push } from "../extensions/notifications/push.ts";
import { nameOf, People, type PeopleData } from "../extensions/people/people.ts";
import { NOTHING_TO_REPORT_TOOL } from "../extensions/routines/routines.ts";
import type { UsageNeeds } from "../extensions/usage/usage-needs.ts";
import { messages } from "./messages.ts";
import { endsOnCards } from "./open-cards.ts";

const context = BACKGROUND_CONTEXT;

/**
 * Whether round `entries`, an answer and its calls' results, has nothing to report: every call is `nothing_to_report`,
 * the one tool that ends a turn. A call that failed ends nothing.
 */
function isQuiet(entries: readonly EntryRecord[]): boolean {
	const failed = failedCalls(entries);
	const parts = (entries[0] === undefined ? undefined : firstMessage(entries[0], "assistant"))?.content ?? [];
	const round = parts.filter((part) => part.type === "toolCall");
	return round.length > 0 && round.every(({ id, name }) => name === NOTHING_TO_REPORT_TOOL && !failed.has(id));
}

type UsageNeedsDeps = {
	/** The owner's address, whose devices take the budget's alerts. */
	owner: string;
	timeZone: string;
	/** What is open only once the extensions are made: nothing here is asked for before. */
	later: {
		harness(): Harness;
		notifications(): Pick<Awaited<ReturnType<typeof notifier>>, "deliver">;
	};
};

export function usageNeeds({ owner, timeZone, later }: UsageNeedsDeps): UsageNeeds {
	const namedIn = (people: Readonly<PeopleData>) => Object.keys(people.names);
	return {
		owner,
		timeZone,
		async people() {
			const people = (await later.harness().snapshot(People, context)) ?? People.definition.initial();
			return { named: namedIn(people), nameOf: (person) => nameOf(people, person) };
		},
		namedIn: async (tx) => namedIn(await tx.doc(People)),
		async notifyOwner(notice) {
			const devices = (await later.harness().snapshot(Push, context))?.devices ?? [];
			const sent = await later.notifications().deliver(
				devices.filter((device) => device.person === owner),
				(language) => ({ ...notice(language), urgency: "normal" }),
			);
			return !sent.includes("failed") || sent.includes("sent");
		},
		startedBy: messages.startedBy,
		ownerOf: async (tx, id) => threadOwner(await tx.doc(Thread, id)),
		ownerNow: async (read, id, context) => threadOwner(await threadState(read, id, context)),
		endsRun: async (round, read, id, context) => isQuiet(round) || (await endsOnCards(read, id, context)),
		withdrawQueued,
		noteCeiling,
	};
}
