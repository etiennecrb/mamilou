// A change to the family calendar as its card shows it, and what became of it: the shapes and names the tools, the
// decision and the interface share. It imports nothing, so the interface reads it without reaching Google or the
// configuration.

export const CALENDAR_LIST_TOOL = "calendar_events";
export const CALENDAR_CREATE_TOOL = "calendar_create";
export const CALENDAR_UPDATE_TOOL = "calendar_update";
export const CALENDAR_DELETE_TOOL = "calendar_delete";

/** The tools whose calls show as a card the person approves or not. */
export const CALENDAR_PROPOSAL_TOOLS: ReadonlySet<string> = new Set([
	CALENDAR_CREATE_TOOL,
	CALENDAR_UPDATE_TOOL,
	CALENDAR_DELETE_TOOL,
]);

/** Longest key of the account the owner types: a service account's JSON file. */
export const ACCOUNT_KEY_MAX = 8_000;
/** Longest calendar ID. */
export const CALENDAR_ID_MAX = 300;

/** How many events one proposal adds at most. */
export const CREATE_MAX = 10;

/** An event as the card shows it and the app writes it. */
export type EventView = {
	title: string;
	/** `YYYY-MM-DD` for an all-day event, the family's local time `YYYY-MM-DDTHH:MM` otherwise. */
	start: string;
	/** The same; an all-day event's last day, included. */
	end: string;
	location?: string;
	description?: string;
	/** The RFC 5545 lines of a repeating event: RRULE, EXDATE, RDATE. */
	recurrence?: string[];
	/** Set on one occurrence of a repeating event: the series' id. */
	series?: string;
};

/** A change the person is asked to approve, as the card shows it. `etag` is the event's version when it was read. */
export type Proposal =
	| { action: "create"; events: EventView[] }
	| { action: "update"; eventId: string; etag: string; before: EventView; after: EventView }
	| { action: "delete"; eventId: string; etag: string; before: EventView };

/**
 * What a call that changes the calendar keeps for its card: the change it proposes and, as it writes it, what became
 * of each event, in the card's order. Once it is over, whoever held it says how it was `asked`: with no answer when it
 * never let the call run.
 */
export type CalendarDetails = { proposal: Proposal; decided?: Decided[]; asked?: { answer?: string } };

/**
 * What became of one event of a proposal: `writing` until its call ends, `unknown` when nothing then says whether it was
 * written. `link` is the event's page in Google Calendar; `error`, what Google said or what went wrong with it.
 */
export type Decided = {
	title: string;
	result: "refused" | "writing" | "done" | "failed" | "unknown";
	eventId?: string;
	link?: string;
	error?: string;
};

/** What became of a proposed change to the calendar once a person answered it, event by event in its card's order. */
export type ChangeOutcome = { action: Proposal["action"]; events: Decided[] };

/** The proposal a card's result carries, read with care: whatever is not one is no card to decide on. */
export function proposalOf(details: unknown): Proposal | undefined {
	const proposal = (details as Partial<CalendarDetails> | undefined)?.proposal;
	const isView = (value: unknown): value is EventView =>
		typeof (value as EventView | undefined)?.title === "string" &&
		typeof (value as EventView).start === "string" &&
		typeof (value as EventView).end === "string";
	switch (proposal?.action) {
		case "create":
			return Array.isArray(proposal.events) && proposal.events.length > 0 && proposal.events.every(isView)
				? proposal
				: undefined;
		case "update":
			return typeof proposal.eventId === "string" && isView(proposal.before) && isView(proposal.after)
				? proposal
				: undefined;
		case "delete":
			return typeof proposal.eventId === "string" && isView(proposal.before) ? proposal : undefined;
		default:
			return undefined;
	}
}

/** The events a proposal shows, in its card's order. */
export function proposedEvents(proposal: Proposal): EventView[] {
	switch (proposal.action) {
		case "create":
			return proposal.events;
		case "update":
			return [proposal.after];
		case "delete":
			return [proposal.before];
	}
}

/** The places of the events a person picked on a card, as its answer keeps them; none for what is no such answer. */
export function pickedOf(choice: unknown): number[] {
	return Array.isArray(choice) ? choice.filter((index): index is number => Number.isInteger(index)) : [];
}

/**
 * What became of the change whose card keeps `details`, once a person answered it, picking the events `picked`, none
 * for a no: what its call said of each so far, the others `writing` until the call is `over`. A call that never ran,
 * as when the calendar's tools went before it could, wrote nothing. `undefined` without a change to show.
 */
export function outcomeOf(details: unknown, picked: readonly number[], over: boolean): ChangeOutcome | undefined {
	const proposal = proposalOf(details);
	if (proposal === undefined) {
		return undefined;
	}
	const { decided, asked } = details as CalendarDetails;
	const ran = asked === undefined || asked.answer !== undefined;
	const ended = ran ? "unknown" : "failed";
	const events = proposedEvents(proposal).map(({ title }, index): Decided => {
		if (!picked.includes(index)) {
			return { title, result: "refused" };
		}
		return decided?.[index] ?? { title, result: over ? ended : "writing" };
	});
	return { action: proposal.action, events };
}
