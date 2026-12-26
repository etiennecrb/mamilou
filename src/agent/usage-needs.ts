// What the app gives the ledger and its limits (`UsageNeeds`): the people's names, and a way to the owner's devices.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { type notifier, Push } from "../extensions/notifications/push.ts";
import { nameOf, People, type PeopleData } from "../extensions/people/people.ts";
import type { UsageNeeds } from "../extensions/usage/usage-needs.ts";

const context = BACKGROUND_CONTEXT;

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
	};
}
