// What a person decides on a calendar card: the events they picked are written by the app, and their next message says so.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Conversation, Harness } from "@earendil-works/pi-durable";
import type { Language } from "../i18n.ts";
import {
	beginWrite,
	CALENDAR_ANSWER,
	CALENDAR_PROPOSAL_TOOLS,
	type CalendarAnswerData,
	decidedAll,
	decisionText,
	proposalOf,
	proposedEvents,
	writeProposal,
} from "./calendar.ts";
import type { CalendarClient } from "./google-calendar.ts";
import type { Messenger } from "./messaging.ts";
import { oneDecisionAtATime, openProposals, sentBefore } from "./transcript.ts";

const context = BACKGROUND_CONTEXT;

type CalendarDecisionsDeps = {
	harness: Harness;
	/** The family calendar, while its connector is on. */
	calendar(): CalendarClient | undefined;
	timeZone: string;
	sendDecision: Messenger["sendDecision"];
	withheld: Messenger["withheld"];
};

export function calendarDecisions({ harness, calendar, timeZone, sendDecision, withheld }: CalendarDecisionsDeps) {
	/** A calendar card's decision, one at a time. */
	const onlyOnce = oneDecisionAtATime();

	/**
	 * Decide on a proposed change to the calendar: the events the person picked (`picked`, by their place in the card;
	 * none when they refused) are written by the app, from what the card showed, then their decision is their next
	 * message, which the model reads as text. Only an open card takes one, once: the request ID is the call's. A write
	 * found begun with no decision after it was interrupted by a stop, and is reported as maybe made, never tried again.
	 */
	async function decide(
		conversation: Conversation,
		call: string,
		picked: readonly number[],
		language: Language,
		person: string,
	): Promise<"sent" | "closed"> {
		const requestId = `calendar:${call}`;
		if (await sentBefore(harness, conversation.id, requestId)) {
			return "sent";
		}
		const client = calendar();
		if (client === undefined) {
			return "closed";
		}
		return onlyOnce(call, async () => {
			const open = await openProposals(conversation, CALENDAR_PROPOSAL_TOOLS);
			const proposal = proposalOf(open.find((candidate) => candidate.call === call)?.details);
			if (proposal === undefined) {
				return "closed";
			}
			// Nothing is written while a limit keeps the decision from the model: the card waits for it to be raised.
			if (await withheld(conversation, person, requestId)) {
				return "sent";
			}
			const chosen = new Set(picked.filter((index) => index < proposedEvents(proposal).length));
			let events = decidedAll(proposal, "refused");
			if (chosen.size > 0) {
				const first = await harness.commit((tx) => beginWrite(tx, conversation.id, call), context);
				events = first
					? await writeProposal(client, proposal, chosen, timeZone)
					: decidedAll(proposal, "unknown", chosen);
			}
			const data: CalendarAnswerData = { call, action: proposal.action, events, by: person };
			// The other cards of the turn close with this message: the model hears they went unanswered.
			const closed = open
				.filter((other) => other.call !== call)
				.flatMap((other) => {
					const shown = proposalOf(other.details);
					return shown === undefined ? [] : proposedEvents(shown).map((event) => event.title);
				});
			return sendDecision(conversation, person, language, {
				requestId,
				text: decisionText(data, closed),
				entry: { kind: CALENDAR_ANSWER, data },
				preview: events.map((event) => event.title).join(", "),
			});
		});
	}

	return { decide };
}
