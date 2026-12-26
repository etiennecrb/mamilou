// What the app gives the ledger and its limits (`UsageNeeds`): the people's names, a way to the owner's devices, and
// how a conversation says who pays for a run, ends one, and keeps what a limit withheld.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { EntryRecord, Harness } from "@earendil-works/pi-durable";
import { callStates, firstMessage, isCard } from "../extensions/conversations/steps.ts";
import { startedBy, Thread, threadOwner, threadState } from "../extensions/conversations/threads.ts";
import { noteCeiling, withdrawQueued } from "../extensions/conversations/withholding.ts";
import { LIBRARY_REQUEST_TOOL } from "../extensions/library/library.ts";
import { type notifier, Push } from "../extensions/notifications/push.ts";
import { nameOf, People, type PeopleData } from "../extensions/people/people.ts";
import { NOTHING_TO_REPORT_TOOL } from "../extensions/routines/routines.ts";
import type { UsageNeeds } from "../extensions/usage/usage-needs.ts";

const context = BACKGROUND_CONTEXT;

/**
 * Whether round `entries`, an answer and its calls' results, ends the run: every call shows a card or is
 * `nothing_to_report`, as the tools that end a turn do (`cardResult`). A call that failed ends nothing, nor one that
 * waited in its turn for the person (`calls.asked`), nor a request for library files the conversation may read already,
 * whose result has no card's details.
 */
function endsRun(entries: readonly EntryRecord[]): boolean {
	const calls = callStates(entries);
	const details = new Map<string, unknown>();
	for (const entry of entries) {
		const result = firstMessage(entry, "toolResult");
		if (result !== undefined) {
			details.set(result.toolCallId, result.details);
		}
	}
	const parts = (entries[0] === undefined ? undefined : firstMessage(entries[0], "assistant"))?.content ?? [];
	const round = parts.filter((part) => part.type === "toolCall");
	const ends = (part: (typeof round)[number]) => {
		const { id, name } = part;
		if (name === NOTHING_TO_REPORT_TOOL) {
			return !calls.failed.has(id);
		}
		const granted = name === LIBRARY_REQUEST_TOOL && !calls.held.has(id) && details.get(id) === undefined;
		return !granted && !calls.asked.has(id) && isCard(part, calls);
	};
	return round.length > 0 && round.every(ends);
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
		startedBy,
		ownerOf: async (tx, id) => threadOwner(await tx.doc(Thread, id)),
		ownerNow: async (read, id, context) => threadOwner(await threadState(read, id, context)),
		endsRun,
		withdrawQueued,
		noteCeiling,
	};
}
