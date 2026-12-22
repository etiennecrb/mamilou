// What comes under an answer once it is written: its actions and how long the work took, or, when the last turn failed
// before answering, the button that asks its message again.

import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Child } from "hono/jsx";
import { type Language, t } from "../i18n.ts";
import { dateFormat } from "./dates.ts";
import {
	ArrowUpToLineIcon,
	CheckIcon,
	CopyIcon,
	GitBranchIcon,
	RotateCcwIcon,
	StopIcon,
	Volume2Icon,
} from "./icons.tsx";
import { ActionsMenu } from "./menu.tsx";
import { spokenLanguage } from "./spoken-language.ts";

/** Where the message a last answer answers is asked again, and its entry. */
export type Retry = { post: string; entry: number };

/** An answer's responses: its first, its last, and the entry the last was committed as. */
export type Answer = { first: AssistantMessage; last: AssistantMessage; entry: number };

/** `ms` as the interface says a length of time: "34 seconds", "2 minutes", "2 min 5 sec". */
function durationOf(ms: number, language: Language): string {
	const unit = (value: number, name: string, unitDisplay: "long" | "short") =>
		new Intl.NumberFormat(language, { style: "unit", unit: name, unitDisplay }).format(value);
	const seconds = Math.max(1, Math.round(ms / 1000));
	if (seconds < 60) {
		return unit(seconds, "second", "long");
	}
	const minutes = Math.floor(seconds / 60);
	const rest = seconds % 60;
	return rest === 0
		? unit(minutes, "minute", "long")
		: `${unit(minutes, "minute", "short")} ${unit(rest, "second", "short")}`;
}

/**
 * How long the work took and when it ended, in this order. It is timed from the person's message (`since`, or the first
 * request's start when the turn follows a divider instead) to the end of the last response, through every response,
 * retry and tool call between. An answer from before pi-ai measured responses gives only its time, and one without a
 * time (none should lack one) nothing.
 */
function workNote({ first, last }: Answer, since: number | undefined, language: Language, timeZone?: string): string[] {
	const ended = last.timestamp + (last.durationMs ?? 0);
	if (!Number.isFinite(ended)) {
		return [];
	}
	const when = dateFormat(language, { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
	// A message is taken up before its first request; a time after it is not one to measure from.
	const started = since !== undefined && since <= first.timestamp ? since : first.timestamp;
	return last.durationMs !== undefined && Number.isFinite(started)
		? [t(language, "workedFor", { duration: durationOf(ended - started, language) }), when.format(ended)]
		: [when.format(ended)];
}

/** An action of an answer that comes and goes, the same as a button of its own and as an item of a phone's menu. */
type Action = { id: string; label: string; icon: () => Child; attributes: Record<string, string> };

const askAgain = (entry: number, retry: Retry, language: Language): Action => ({
	id: `answer-${entry}-retry`,
	label: t(language, "retryAnswer"),
	icon: RotateCcwIcon,
	attributes: retryAttributes(retry),
});

const branchFrom = (entry: number, post: string, language: Language): Action => ({
	id: `answer-${entry}-branch`,
	label: t(language, "branchFromHere"),
	icon: GitBranchIcon,
	attributes: {
		"hx-post": post,
		"hx-vals": JSON.stringify({ entry }),
		"hx-confirm": t(language, "branchQuestion"),
		"data-confirm-detail": t(language, "branchDetail"),
		"data-confirm-label": t(language, "branchConfirm"),
		"data-confirm-variant": "primary",
		"hx-disabled-elt": "this",
	},
});

/**
 * Under an answered turn: a button back to its start (app/transcript.js puts the question it answers at the top, where
 * following stops), then the answer's actions. A wide screen shows each as a button of its own, then a note of when the
 * answer was written and how long the work took; a phone, which has the room for two buttons, gathers them in a menu,
 * with that note (`workNote`) atop it (the CSS shows one or the other). The actions: Copy answer, which copies its text
 * (app/transcript.js), Read aloud, which reads it with a voice of the device in the language it is written in
 * (app/speech.js), Ask again, under the last answer, and Branch from here. The menu, and the buttons' tooltips, open
 * above their button, over the answer, so the last answer's do not run past the transcript's end, where the composer
 * cuts them; on a phone the menu is a sheet. With a pointer the toolbar shows on hover; a touch screen, which has no
 * hover, always shows it. Ask again refused for a limit says why beside the toolbar (`RefusalLine`).
 */
export function AnswerToolbar({
	answer,
	text,
	since,
	retry,
	branch,
	language,
	timeZone,
}: {
	/** Its responses: the last one's entry names its menu on the page and is where a branch from it starts. */
	answer: Answer;
	text: string;
	/** When the person's message was taken up. */
	since?: number;
	/** Where the message this last answer answers is asked again, when the reader may. */
	retry?: Retry;
	/** Where a branch from this answer is made, when the reader may make one. */
	branch?: string;
	language: Language;
	timeZone?: string;
}) {
	const { entry } = answer;
	const spoken = spokenLanguage(text, language);
	const parts = workNote(answer, since, language, timeZone);
	// The same as a button and as a menu item: it names the answer it reads.
	const speakAttributes = {
		"data-speak": `answer-${entry}`,
		"data-lang": spoken,
		"data-code-label": t(spoken, "spokenCodeBlock"),
	};
	const actions = [
		...(retry === undefined ? [] : [askAgain(entry, retry, language)]),
		...(branch === undefined ? [] : [branchFrom(entry, branch, language)]),
	];
	return (
		<div class="answer-toolbar">
			<button
				class="btn"
				data-variant="ghost"
				data-size="icon-sm"
				type="button"
				data-to-start
				aria-label={t(language, "backToStart")}
				data-tooltip={t(language, "backToStart")}
				data-side="top"
				data-align="start"
			>
				<ArrowUpToLineIcon />
			</button>
			{/* Copy answer takes the text from the menu's item, which holds it. Read aloud names its answer as the menu's
			    item does (data-speak), so either stops it (app/speech.js); Ask again and Branch from here come and go,
			    and their ids let the morphs match them. */}
			<div class="answer-actions">
				<button
					class="btn copy-button"
					data-variant="ghost"
					data-size="icon-sm"
					type="button"
					data-copy-answer
					aria-label={t(language, "copyAnswer")}
					data-tooltip={t(language, "copyAnswer")}
					data-copied-label={t(language, "copied")}
					data-side="top"
				>
					<CopyIcon />
					<CheckIcon />
				</button>
				<button
					class="btn"
					data-variant="ghost"
					data-size="icon-sm"
					type="button"
					id={`answer-${entry}-read`}
					{...speakAttributes}
					data-tooltip={t(language, "readAloud")}
					data-reading-tooltip={t(language, "stopReading")}
					data-side="top"
				>
					<span class="speak-start">
						<Volume2Icon />
						<span class="sr-only">{t(language, "readAloud")}</span>
					</span>
					<span class="speak-stop">
						<StopIcon />
						<span class="sr-only">{t(language, "stopReading")}</span>
					</span>
				</button>
				{actions.map(({ id, label, icon: Icon, attributes }) => (
					<button
						class="btn"
						data-variant="ghost"
						data-size="icon-sm"
						type="button"
						id={id}
						{...attributes}
						aria-label={label}
						data-tooltip={label}
						data-side="top"
					>
						<Icon />
					</button>
				))}
				{parts.length > 0 && <p class="answer-note">{parts.join(" · ")}</p>}
			</div>
			<ActionsMenu
				id={`answer-${entry}`}
				menu={`answer-${entry}-menu`}
				label={t(language, "answerActions")}
				tooltip={t(language, "answerActions")}
				align="start"
				side="top"
				note={parts.length > 0 ? parts.join("\n") : undefined}
			>
				<button type="button" role="menuitem" data-copy={text} data-copied-label={t(language, "copied")}>
					<CopyIcon />
					{t(language, "copyAnswer")}
				</button>
				{/* Hidden until the device has a voice of its own for the answer's language (app/speech.js, app.css). */}
				<button type="button" role="menuitem" id={`answer-${entry}-speak`} {...speakAttributes}>
					<Volume2Icon />
					<span class="speak-start">{t(language, "readAloud")}</span>
					<span class="speak-stop">{t(language, "stopReading")}</span>
				</button>
				{actions.map(({ label, icon: Icon, attributes }) => (
					<button type="button" role="menuitem" {...attributes}>
						<Icon />
						{label}
					</button>
				))}
			</ActionsMenu>
			{retry !== undefined && <RefusalLine id={refusalId(retry)} />}
		</div>
	);
}

/** The id of the line that says why Ask again of `retry`'s message was refused. */
const refusalId = (retry: Retry) => `retry-refusal-${retry.entry}`;

/** What makes a button ask `retry`'s message again, and names the line that says why a limit refused it. */
const retryAttributes = (retry: Retry) => ({
	"hx-post": retry.post,
	"hx-vals": JSON.stringify({ entry: retry.entry }),
	"hx-disabled-elt": "this",
	"data-refusal": refusalId(retry),
});

/**
 * Where the page says why a limit refused what a button asked (`data-refusal` names it): hidden and empty until then,
 * when app/transcript.js writes the server's words in it, and calm, in the amber of a limit's notice.
 */
export function RefusalLine({ id }: { id: string }) {
	return <p id={id} class="limit-refusal" hidden />;
}

/**
 * Under a last turn that failed before it answered (its response's error, or the notice that the message got none):
 * Ask again, which makes a version with the same message, as the last answer's toolbar does, and the line that says
 * why a limit refused it.
 */
export function FailedRetry({ retry, language }: { retry: Retry; language: Language }) {
	return (
		<div class="failed-retry">
			<button class="btn" data-variant="outline" data-size="sm" type="button" {...retryAttributes(retry)}>
				<RotateCcwIcon />
				{t(language, "retryAnswer")}
			</button>
			<RefusalLine id={refusalId(retry)} />
		</div>
	);
}
