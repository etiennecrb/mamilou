// What a person decides on a calendar card: the events they picked are written by the app, and their next message says
// so.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type Conversation, type ConversationId, defineDoc, type Harness, type Tx } from "@earendil-works/pi-durable";
import type { Language } from "../../shared/language.ts";
import type { Messenger } from "../conversations/messaging.ts";
import { oneDecisionAtATime, openProposals, sentBefore } from "../conversations/transcript.ts";
import { changesOf, writeOf } from "./calendar-events.ts";
import {
	CALENDAR_ANSWER,
	CALENDAR_LIST_TOOL,
	CALENDAR_PROPOSAL_TOOLS,
	type CalendarAnswerData,
	type Decided,
	type Proposal,
	proposalOf,
	proposedEvents,
} from "./calendar-model.ts";
import { type CalendarClient, CalendarError, type GoogleEvent, UnansweredWrite } from "./google-calendar.ts";

const context = BACKGROUND_CONTEXT;

/**
 * The calls whose change the app began to write, in each conversation: one found here with no decision after it was
 * interrupted, and may or may not have been made. A few call IDs: stored whole, the latest ones only.
 */
const CalendarWrites = defineDoc<{ calls: string[] }>({
	kind: "calendar.writes",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ calls: [] }),
	checkpointWhen: () => true,
});
const WRITES_KEPT = 100;

/** Records that the app begins to write `call`'s change, inside a commit; `false` when it already began once. */
async function beginWrite(tx: Tx, id: ConversationId, call: string): Promise<boolean> {
	const doc = await tx.doc(CalendarWrites, id);
	if (doc.calls.includes(call)) {
		return false;
	}
	doc.calls = [...doc.calls, call].slice(-WRITES_KEPT);
	return true;
}

/** The event's page in Google Calendar, when Google gave one that is. */
function linkOf(event: GoogleEvent): string | undefined {
	return event.htmlLink?.startsWith("https://www.google.com/calendar/event?") === true ? event.htmlLink : undefined;
}

/** Why Google refused a change, or left it unknown, in words the model and the person can act on. */
function refusalOf(error: unknown): string {
	if (error instanceof CalendarError) {
		switch (error.status) {
			case 412:
				return "the event changed since the card was shown, so it was left as it is";
			case 404:
			case 410:
				return "the event is no longer in the calendar";
			case 403:
				return `${error.message}; the service account needs "Make changes to events" on the family calendar`;
		}
		return error.message;
	}
	return error instanceof Error ? error.message : String(error);
}

/**
 * Write the events of `proposal` the person picked (`picked`, by their place in the card), one after another, and say
 * what became of each; the others are refused. An event Google refuses is `failed`, one it gives no clear answer to is
 * `unknown`, and the next ones are still tried.
 */
export async function writeProposal(
	client: CalendarClient,
	proposal: Proposal,
	picked: ReadonlySet<number>,
	timeZone: string,
): Promise<Decided[]> {
	const decided: Decided[] = [];
	for (const [index, event] of proposedEvents(proposal).entries()) {
		if (!picked.has(index)) {
			decided.push({ title: event.title, result: "refused" });
			continue;
		}
		try {
			if (proposal.action === "create") {
				const made = await client.insert(writeOf(event, timeZone));
				const link = linkOf(made);
				decided.push({ title: event.title, result: "done", eventId: made.id, ...(link ? { link } : {}) });
			} else if (proposal.action === "update") {
				const changes = changesOf(proposal.before, proposal.after, timeZone);
				const made = await client.patch(proposal.eventId, proposal.etag, changes);
				const link = linkOf(made);
				decided.push({ title: event.title, result: "done", eventId: made.id, ...(link ? { link } : {}) });
			} else {
				await client.remove(proposal.eventId, proposal.etag);
				decided.push({ title: event.title, result: "done", eventId: proposal.eventId });
			}
		} catch (error) {
			const result = error instanceof UnansweredWrite ? "unknown" : "failed";
			decided.push({ title: event.title, result, error: refusalOf(error) });
		}
	}
	return decided;
}

/** Every event of `proposal` with one result: refused by the person, or written by an attempt that was interrupted. */
function decidedAll(proposal: Proposal, result: "refused" | "unknown", picked?: ReadonlySet<number>): Decided[] {
	return proposedEvents(proposal).map((event, index) => ({
		title: event.title,
		result: picked === undefined || picked.has(index) ? result : "refused",
	}));
}

/**
 * What the model reads of the person's decision: each event, what became of it, and, when other cards of the turn
 * closed unanswered with it, that they did.
 */
export function decisionText(data: CalendarAnswerData, closed: readonly string[] = []): string {
	const done: Record<Proposal["action"], (quoted: string, id: string) => string> = {
		create: (quoted, id) => `${quoted} is in the family calendar${id}.`,
		update: (quoted, id) => `${quoted} is changed${id}.`,
		delete: (quoted) => `${quoted} is deleted from the family calendar.`,
	};
	const refused: Record<Proposal["action"], (quoted: string) => string> = {
		create: (quoted) => `I did not approve adding ${quoted}: leave it out.`,
		update: (quoted) => `I did not approve changing ${quoted}: leave it as it is.`,
		delete: (quoted) => `I did not approve deleting ${quoted}: leave it as it is.`,
	};
	const lines = data.events.map((event) => {
		const quoted = JSON.stringify(event.title);
		if (event.result === "done") {
			return done[data.action](quoted, event.eventId === undefined ? "" : ` (id ${event.eventId})`);
		}
		if (event.result === "refused") {
			return refused[data.action](quoted);
		}
		if (event.result === "failed") {
			return `Google Calendar refused ${quoted}: ${event.error ?? "no reason given"}. Nothing was changed for it.`;
		}
		const why =
			event.error === undefined
				? "the app stopped while writing it"
				: `Google Calendar gave no clear answer (${event.error})`;
		return `${quoted} may or may not be written: ${why}. Check with ${CALENDAR_LIST_TOOL} before proposing it again.`;
	});
	const approved = data.events.some((event) => event.result !== "refused");
	if (closed.length > 0) {
		lines.push(
			`Your other proposals of that turn were closed unanswered: ${closed.map((title) => JSON.stringify(title)).join(", ")}. Propose them again, one at a time, if they are still wanted.`,
		);
	}
	return [approved ? "I approved your proposal." : "", ...lines].filter((line) => line !== "").join("\n");
}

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
			});
		});
	}

	return { decide };
}
