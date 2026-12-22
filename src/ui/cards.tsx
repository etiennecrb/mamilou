// The cards of a turn, where the assistant's call asks the person something: a question, a request to read the library,
// a change to the calendar or to a schedule, or a step to allow. What was answered, and which still take an answer.

import type { EntryRecord } from "@earendil-works/pi-durable";
import { ANSWER, type AnswerData, GRANT, type GrantData } from "../agent/ask.ts";
import { CALENDAR_ANSWER, type CalendarAnswerData } from "../agent/calendar.ts";
import { isMessageEntry } from "../agent/message-model.ts";
import { SCHEDULING, type SchedulingData } from "../agent/schedules.ts";
import {
	type CallStates,
	firstMessage,
	isCalendarProposal,
	isCard,
	isGrantRequest,
	isHeld,
	isScheduleProposal,
} from "../agent/steps.ts";

/** The person's answers to question cards, by the call that asked. */
export function answersByCall(entries: readonly EntryRecord[]): Map<string, AnswerData> {
	const answers = new Map<string, AnswerData>();
	for (const entry of entries) {
		if (entry.kind === ANSWER) {
			const data = entry.data as AnswerData;
			answers.set(data.call, data);
		}
	}
	return answers;
}

/** The person's answers to requests to read the library, by the call that asked. */
export function grantsByCall(entries: readonly EntryRecord[]): Map<string, GrantData> {
	const grants = new Map<string, GrantData>();
	for (const entry of entries) {
		if (entry.kind === GRANT) {
			const data = entry.data as GrantData;
			grants.set(data.call, data);
		}
	}
	return grants;
}

/** The decisions on proposed changes to the calendar, by the call that proposed. */
export function calendarsByCall(entries: readonly EntryRecord[]): Map<string, CalendarAnswerData> {
	const decisions = new Map<string, CalendarAnswerData>();
	for (const entry of entries) {
		if (entry.kind === CALENDAR_ANSWER) {
			const data = entry.data as CalendarAnswerData;
			decisions.set(data.call, data);
		}
	}
	return decisions;
}

/** The decisions on proposed schedules, by the call that proposed. */
export function schedulingsByCall(entries: readonly EntryRecord[]): Map<string, SchedulingData> {
	const decisions = new Map<string, SchedulingData>();
	for (const entry of entries) {
		if (entry.kind === SCHEDULING) {
			const data = entry.data as SchedulingData;
			decisions.set(data.call, data);
		}
	}
	return decisions;
}

/** The tools a request made after one of them could have been steered by what they brought back: MCP servers'. */
const OUTSIDE_TOOLS = "mcp__";

/**
 * The requests to read the library and the proposed changes to the calendar made after the conversation called a web or
 * maps tool, by call id. A call held for approval did not run, so it called nothing.
 */
export function requestsAfterWeb(entries: readonly EntryRecord[], calls: CallStates): Set<string> {
	const { failed } = calls;
	const after = new Set<string>();
	let web = false;
	for (const entry of entries) {
		for (const part of firstMessage(entry, "assistant")?.content ?? []) {
			if (part.type !== "toolCall") {
				continue;
			}
			if (
				(isGrantRequest(part, failed) || isCalendarProposal(part, failed) || isScheduleProposal(part, failed)) &&
				web
			) {
				after.add(part.id);
			}
			if (part.name.startsWith(OUTSIDE_TOOLS) && !isHeld(part, calls)) {
				web = true;
			}
		}
	}
	return after;
}

/**
 * The question cards that still take an answer, by call id: those shown since the person's last message, their call
 * answered without error. Writing something else instead closes them, as an answer does. Requests to read the library
 * and proposed changes to the calendar are cards too, and are among them.
 */
export function openQuestions(entries: readonly EntryRecord[], calls: CallStates): Set<string> {
	const open = new Set<string>();
	const shown = new Set<string>();
	for (const entry of entries.toReversed()) {
		if (isMessageEntry(entry)) {
			break;
		}
		const result = firstMessage(entry, "toolResult");
		if (result !== undefined && !result.isError) {
			shown.add(result.toolCallId);
		}
		for (const part of firstMessage(entry, "assistant")?.content ?? []) {
			if (isCard(part, calls) && shown.has(part.id)) {
				open.add(part.id);
			}
		}
	}
	return open;
}
