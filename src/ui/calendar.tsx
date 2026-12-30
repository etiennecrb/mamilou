// A proposed change to the family calendar, as a card in its turn (`calendar.ts`). While it is open, the person
// approves it, unticking the new events they do not want, or leaves the calendar as it is; once decided, or followed by
// another message, it stays as a record, the events written ticked.

import type { ToolCall } from "@earendil-works/pi-ai";
import {
	type ChangeOutcome,
	type EventView,
	type Proposal,
	proposedEvents,
} from "../extensions/calendar/calendar-model.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { DAY } from "../shared/zone.ts";
import { ChangeRecord, DecisionCard } from "./card.tsx";
import { dateFormat, wallDay } from "./dates.ts";
import { ClockIcon, MapPinIcon } from "./icons.tsx";

/** What a calendar card needs beyond its proposal. */
type CalendarDraw = {
	/** Where a decision goes, while the card takes one. */
	post?: string;
	/** What became of it, once decided. */
	answer?: ChangeOutcome;
	/** Whether the conversation used web tools before the proposal: what it read there may be what asks. */
	web: boolean;
};

/** When an event is, in the person's language: its day or days, and its hours. */
function whenText(event: Pick<EventView, "start" | "end">, language: Language): string {
	const day = (local: string) => wallDay(local, language);
	const hour = (local: string) => local.slice(11, 16);
	if (DAY.test(event.start)) {
		const days = event.end === event.start ? day(event.start) : `${day(event.start)} – ${day(event.end)}`;
		return `${days}, ${t(language, "calendarAllDay")}`;
	}
	if (event.end.slice(0, 10) === event.start.slice(0, 10)) {
		return `${day(event.start)}, ${hour(event.start)} – ${hour(event.end)}`;
	}
	return `${day(event.start)}, ${hour(event.start)} – ${day(event.end)}, ${hour(event.end)}`;
}

/** A repeating event's rule as written, without its RRULE prefix: plain enough for "FREQ=WEEKLY;BYDAY=WE". */
function repeatsText(event: EventView): string | undefined {
	return event.recurrence?.map((line) => line.replace(/^RRULE:/, "")).join("; ");
}

/** What a change applies to, when the event repeats: one occurrence, or all of them. */
function scopeOf(event: EventView, action: Proposal["action"]): MessageKey | undefined {
	if (event.series !== undefined) {
		return "calendarOccurrence";
	}
	return action !== "create" && event.recurrence !== undefined ? "calendarSeries" : undefined;
}

/** The rows of what an event has beyond its time and place: its notes, how it repeats, and what a change applies to. */
function Details({ event, action, language }: { event: EventView; action: Proposal["action"]; language: Language }) {
	const scope = scopeOf(event, action);
	const repeats = repeatsText(event);
	const rows: [MessageKey, string][] = [
		...(event.description === undefined ? [] : [["calendarNotes", event.description] as [MessageKey, string]]),
		...(repeats === undefined ? [] : [["calendarRepeats", repeats] as [MessageKey, string]]),
		...(scope === undefined ? [] : [["calendarScope", t(language, scope)] as [MessageKey, string]]),
	];
	if (rows.length === 0) {
		return null;
	}
	return (
		<dl class="calendar-event">
			{rows.map(([label, value]) => (
				<div>
					<dt>{t(language, label)}</dt>
					<dd>{value}</dd>
				</div>
			))}
		</dl>
	);
}

/** An event's hours under its title: "18:00 – 19:00", "All day", or its whole span when it runs over several days. */
function hoursText(event: EventView, language: Language): string {
	const sameDay = event.end.slice(0, 10) === event.start.slice(0, 10);
	if (!sameDay) {
		return whenText(event, language);
	}
	return DAY.test(event.start)
		? t(language, "calendarAllDayLine")
		: `${event.start.slice(11, 16)} – ${event.end.slice(11, 16)}`;
}

/** The tile beside an event: the weekday of its first day, its number large, and its month. */
function DateTile({ event, language }: { event: EventView; language: Language }) {
	const date = new Date(`${event.start.slice(0, 10)}T00:00:00Z`);
	if (Number.isNaN(date.getTime())) {
		return null;
	}
	const part = (options: Intl.DateTimeFormatOptions) =>
		dateFormat(language, { ...options, timeZone: "UTC" }).format(date);
	return (
		<span class="date-tile">
			<span class="date-tile-weekday">{part({ weekday: "short" })}</span>
			<span class="date-tile-day">{part({ day: "numeric" })}</span>
			<span class="date-tile-month">{part({ month: "short" })}</span>
		</span>
	);
}

/** A field a change changes: its label, what the event had, none for one it gains, and what it will have. */
type FieldChange = { label: MessageKey; was: string | undefined; will: string };

/** What a change to an event changes: each field that differs, as it was and as it will be. */
function changesOf(before: EventView, after: EventView, language: Language): FieldChange[] {
	const fields: [MessageKey, (view: EventView) => string | undefined][] = [
		["calendarFieldTitle", (view) => view.title],
		["calendarWhen", (view) => whenText(view, language)],
		["calendarWhere", (view) => view.location],
		["calendarNotes", (view) => view.description],
		["calendarRepeats", repeatsText],
	];
	return fields.flatMap(([label, read]) => {
		const was = read(before);
		const will = read(after);
		return was === will ? [] : [{ label, was, will: will ?? t(language, "calendarRemoved") }];
	});
}

/**
 * An event as a card shows it, from the proposal alone: a date tile, its title, its hours and its place, and what else
 * it has; for a change, a line per field that changes, before → after; for a deletion, the event struck through.
 */
function EventSummary({
	event,
	action,
	before,
	language,
}: {
	event: EventView;
	action: Proposal["action"];
	before?: EventView;
	language: Language;
}) {
	const changes = before === undefined ? [] : changesOf(before, event, language);
	return (
		<div class="calendar-item" data-action={action}>
			<DateTile event={event} language={language} />
			<div class="calendar-item-body">
				<p class="calendar-item-title">{event.title}</p>
				<p class="calendar-item-line">
					<ClockIcon />
					<span>{hoursText(event, language)}</span>
				</p>
				{event.location !== undefined && (
					<p class="calendar-item-line">
						<MapPinIcon />
						<span>{event.location}</span>
					</p>
				)}
				<Details event={event} action={action} language={language} />
				{changes.length > 0 && (
					<ul class="calendar-changes">
						{changes.map(({ label, was, will }) => (
							<li>
								<span class="calendar-change-label">{t(language, label)}</span>
								{was !== undefined && (
									<>
										<del>{was}</del>
										<span aria-hidden="true">→</span>
									</>
								)}
								<ins>{will}</ins>
							</li>
						))}
					</ul>
				)}
			</div>
		</div>
	);
}

/** A card's heading: what Mamilou wants to do. */
function headingOf(proposal: Proposal, language: Language): string {
	switch (proposal.action) {
		case "create":
			return proposal.events.length === 1
				? t(language, "calendarCreateTitle")
				: t(language, "calendarCreateTitleMany", { count: proposal.events.length });
		case "update":
			return t(language, "calendarUpdateTitle");
		case "delete":
			return t(language, "calendarDeleteTitle");
	}
}

const APPROVE: Record<Proposal["action"], MessageKey> = {
	create: "calendarAdd",
	update: "calendarChange",
	delete: "calendarDelete",
};

/** The event's page in Google Calendar, as the app stored it: nothing else is linked. */
const isEventLink = (link: string | undefined): link is string =>
	link?.startsWith("https://www.google.com/calendar/event?") === true;

export function CalendarCard({
	call,
	proposal,
	draw,
	language,
}: {
	call: ToolCall;
	proposal: Proposal;
	draw: CalendarDraw;
	language: Language;
}) {
	const id = `calendar-${call.id}`;
	const events = proposedEvents(proposal);
	const before = proposal.action === "update" ? proposal.before : undefined;
	const heading = headingOf(proposal, language);
	if (draw.post === undefined) {
		const changes = events.map((event, index) => {
			const decided = draw.answer?.events[index];
			const done = decided?.result === "done";
			return {
				done,
				what: (
					<>
						<EventSummary event={event} action={proposal.action} before={before} language={language} />
						{done && proposal.action !== "delete" && isEventLink(decided.link) && (
							<a class="calendar-link" href={decided.link} target="_blank" rel="noopener noreferrer">
								{t(language, "calendarOpen")}
							</a>
						)}
					</>
				),
			};
		});
		return <ChangeRecord id={id} title={heading} changes={changes} />;
	}
	const many = events.length > 1;
	return (
		<DecisionCard
			id={id}
			kind="calendar"
			call={call.id}
			post={draw.post}
			title={heading}
			hint={t(language, many ? "calendarHintMany" : "calendarHint")}
			web={draw.web}
			refuse={{ value: "refuse", label: t(language, "calendarRefuse") }}
			approve={{ value: "approve", label: t(language, APPROVE[proposal.action]) }}
			destructive={proposal.action === "delete"}
			language={language}
		>
			{many ? (
				<div class="ask-choices">
					{events.map((event, index) => (
						<label class="ask-option">
							<input class="input" type="checkbox" name="pick" value={String(index)} checked />
							<span class="ask-option-text">
								<EventSummary event={event} action={proposal.action} language={language} />
							</span>
						</label>
					))}
				</div>
			) : (
				<div class="calendar-one">
					<input type="hidden" name="pick" value="0" />
					{events[0] !== undefined && (
						<EventSummary event={events[0]} action={proposal.action} before={before} language={language} />
					)}
				</div>
			)}
		</DecisionCard>
	);
}

const DONE: Record<Proposal["action"], MessageKey> = {
	create: "calendarAdded",
	update: "calendarChanged",
	delete: "calendarDeleted",
};

/**
 * The person's decision on a card, in their bubble: what is being written, was written, was not approved, was not done
 * or may not be saved. Why it was not done is the assistant's to say: Google refused it, or was never asked.
 */
export function calendarLine(data: ChangeOutcome, language: Language): string {
	const titles = (result: ChangeOutcome["events"][number]["result"]) =>
		data.events
			.filter((event) => event.result === result)
			.map((event) => event.title)
			.join(", ");
	const lines: [MessageKey, string][] = [
		[DONE[data.action], titles("done")],
		["calendarWriting", titles("writing")],
		["calendarRefused", titles("refused")],
		["calendarFailed", titles("failed")],
		["calendarUnknown", titles("unknown")],
	];
	return lines
		.filter(([, names]) => names !== "")
		.map(([key, names]) => t(language, key, { titles: names }))
		.join("\n");
}
