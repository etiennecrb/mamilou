// The changes to the family calendar: what the person is asked of each, before it is made (`calendarApprovals`), and
// writing the ones they allowed. A change is proposed whole: the events as they will be, and those of today beside
// them, read when it is asked, so what is written is what the person saw.

import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { JsonObject, ToolExecutionApi } from "@earendil-works/pi-durable";
import {
	CalendarInputError,
	changedEvent,
	changesOf,
	type EventArgs,
	newEvent,
	viewOf,
	writeOf,
} from "./calendar-events.ts";
import {
	CALENDAR_CREATE_TOOL,
	CALENDAR_DELETE_TOOL,
	CALENDAR_LIST_TOOL,
	CALENDAR_UPDATE_TOOL,
	type CalendarDetails,
	type Decided,
	type Proposal,
	pickedOf,
	proposedEvents,
} from "./calendar-model.ts";
import { type CalendarClient, CalendarError, EVENT_ID, type GoogleEvent, UnansweredWrite } from "./google-calendar.ts";

/** What the calendar needs of the app it is in. */
export type CalendarNeeds = {
	/** The family calendar as it is connected now; `undefined` once it no longer is. */
	client: () => CalendarClient | undefined;
	/** The zone the family's times are in. */
	timeZone: string;
	/**
	 * Who said yes to the call that `api` is, and what it then does: what the tool's rule of `calendarApprovals` made of
	 * their choice (`choose`). `undefined` when nobody did, whatever the reason: the call then changes nothing.
	 */
	allowed: (
		api: Pick<ToolExecutionApi, "memo">,
		context: Context,
	) => Promise<{ by: string; runs: JsonValue } | undefined>;
};

/** What a call writes once allowed: the events of `proposal` the person picked, by their place on the card. */
export type AllowedChange = { proposal: Proposal; picked: number[] };

/** The calendar as it is connected, or an error the model reads. */
export function connected(client: CalendarNeeds["client"]): CalendarClient {
	const calendar = client();
	if (calendar === undefined) {
		throw new CalendarError("The family calendar is not connected any more.");
	}
	return calendar;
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
 * `unknown`, and the next ones are still tried. `told` hears what became of the events so far after each write.
 */
export async function writeProposal(
	client: CalendarClient,
	proposal: Proposal,
	picked: ReadonlySet<number>,
	timeZone: string,
	told: (decided: Decided[]) => Promise<void> = async () => undefined,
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
		await told([...decided]);
	}
	return decided;
}

/** What the model reads of a change the person allowed: each event of it, and what became of it. */
export function changeText(action: Proposal["action"], decided: readonly Decided[]): string {
	const done: Record<Proposal["action"], (quoted: string, id: string) => string> = {
		create: (quoted, id) => `${quoted} is in the family calendar${id}.`,
		update: (quoted, id) => `${quoted} is changed${id}.`,
		delete: (quoted) => `${quoted} is deleted from the family calendar.`,
	};
	const refused: Record<Proposal["action"], (quoted: string) => string> = {
		create: (quoted) => `The person did not approve adding ${quoted}: leave it out.`,
		update: (quoted) => `The person did not approve changing ${quoted}: leave it as it is.`,
		delete: (quoted) => `The person did not approve deleting ${quoted}: leave it as it is.`,
	};
	const lines = decided.map((event) => {
		const quoted = JSON.stringify(event.title);
		if (event.result === "done") {
			return done[action](quoted, event.eventId === undefined ? "" : ` (id ${event.eventId})`);
		}
		if (event.result === "refused") {
			return refused[action](quoted);
		}
		const why = event.error ?? "no reason given";
		return event.result === "failed"
			? `Google Calendar refused ${quoted}: ${why}. Nothing was changed for it.`
			: `${quoted} may or may not be written: Google Calendar gave no clear answer (${why}). Check with ${CALENDAR_LIST_TOOL} before proposing it again.`;
	});
	return ["The person approved your proposal.", ...lines].join("\n");
}

/** The event `eventId` as it stands, for a proposal to change it; throws what the model can do instead. */
async function currentEvent(client: CalendarClient, eventId: string): Promise<GoogleEvent & { etag: string }> {
	if (!EVENT_ID.test(eventId)) {
		throw new CalendarInputError(`"${eventId}" is not an event id: ${CALENDAR_LIST_TOOL} gives them.`);
	}
	let event: GoogleEvent;
	try {
		event = await client.get(eventId);
	} catch (error) {
		if (error instanceof CalendarError && (error.status === 404 || error.status === 410)) {
			throw new CalendarInputError(`The family calendar has no event ${eventId}: ${CALENDAR_LIST_TOOL} gives the ids.`);
		}
		throw error;
	}
	if (event.status === "cancelled") {
		throw new CalendarInputError(`The event ${eventId} is cancelled already.`);
	}
	const { etag } = event;
	if (etag === undefined) {
		throw new CalendarError(`Google gave the event ${eventId} without its version.`);
	}
	return { ...event, etag };
}

/** What a call proposes, checked, once the event it changes is read. */
type Propose = (args: unknown, needs: Pick<CalendarNeeds, "client" | "timeZone">) => Promise<Proposal>;

const PROPOSE: Readonly<Record<string, Propose>> = {
	[CALENDAR_CREATE_TOOL]: async (args) => ({
		action: "create",
		events: (args as { events: EventArgs[] }).events.map((event) => newEvent(event)),
	}),
	[CALENDAR_UPDATE_TOOL]: async (args, { client, timeZone }) => {
		const changes = args as EventArgs & { eventId: string };
		const event = await currentEvent(connected(client), changes.eventId);
		const before = viewOf(event);
		const after = changedEvent(before, changes);
		if (Object.keys(changesOf(before, after, timeZone)).length === 0) {
			throw new CalendarInputError(`That changes nothing in ${JSON.stringify(before.title)}.`);
		}
		return { action: "update", eventId: event.id, etag: event.etag, before, after };
	},
	[CALENDAR_DELETE_TOOL]: async (args, { client }) => {
		const event = await currentEvent(connected(client), (args as { eventId: string }).eventId);
		return { action: "delete", eventId: event.id, etag: event.etag, before: viewOf(event) };
	},
};

/**
 * How each tool that changes the calendar asks the person first, by the tool's name, for the app to hold its calls by:
 * always, and for one call at a time. The card shows the proposal, and the person picks its events by their place.
 */
export function calendarApprovals(needs: Pick<CalendarNeeds, "client" | "timeZone">) {
	const rule = (propose: Propose) => ({
		atLeast: "ask" as const,
		/** Checks the call, an error for a wrong one, and reads the event it changes. It writes nothing. */
		prepare: async (args: unknown) => {
			const proposal = await propose(args, needs);
			return { shown: { proposal } satisfies CalendarDetails as JsonObject, runs: proposal as JsonValue };
		},
		/** The events picked of those shown; `undefined` when none is, which is a no. */
		choose: (runs: JsonValue, choice: JsonValue | undefined) => {
			const proposal = runs as Proposal;
			const shown = proposedEvents(proposal).length;
			const picked = [...new Set(pickedOf(choice))].filter((index) => index >= 0 && index < shown);
			return picked.length === 0
				? undefined
				: { runs: { proposal, picked } satisfies AllowedChange as JsonValue, choice: picked };
		},
	});
	return Object.fromEntries(Object.entries(PROPOSE).map(([tool, propose]) => [tool, rule(propose)]));
}
