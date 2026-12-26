// What comes under an answer once it is written: its actions and how long the work took, or, when the last turn failed
// before answering, the button that asks its message again.

import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Child } from "hono/jsx";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { dateFormat } from "./dates.ts";
import {
	ArrowUpToLineIcon,
	CheckIcon,
	CopyIcon,
	EllipsisIcon,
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

// Each made once, as those of dates are (dates.ts).
const units = new Map<string, Intl.NumberFormat>();

/** `ms` as the interface says a length of time: "34 seconds", "2 minutes", "2 min 5 sec". */
function durationOf(ms: number, language: Language): string {
	const unit = (value: number, name: string, unitDisplay: "long" | "short") => {
		const key = `${language} ${name} ${unitDisplay}`;
		const format = units.get(key) ?? new Intl.NumberFormat(language, { style: "unit", unit: name, unitDisplay });
		units.set(key, format);
		return format.format(value);
	};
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

/** An action of an answer that comes and goes. */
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
		"data-at-rest": "true",
	},
});

/**
 * Under an answered turn: a button back to its start (app/transcript.js puts the question it answers at the top, where
 * following stops), then the answer's actions. A wide screen shows each as a button of its own, then a note of when the
 * answer was written and how long the work took; a phone, which has the room for two buttons, shows one that opens the
 * page's menu for them, with that note (`workNote`) atop it (`AnswerMenu`; the CSS shows one or the other). The
 * actions: Copy answer, which copies its text (app/messages.js), Read aloud, which reads it with a voice of the device
 * in the language it is written in (app/speech.js), Ask again, under the last answer, and Branch from here. The
 * buttons' tooltips open above them, over the answer, so the last answer's do not run past the transcript's end, where
 * the composer cuts them. With a pointer the toolbar shows on hover; a touch screen, which has no hover, always shows
 * it. Ask again refused for a limit says why beside the toolbar (`RefusalLine`).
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
	/** Its responses: the last one's entry names its buttons on the page and is where a branch from it starts. */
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
			{/* Each button's tooltip is what a phone's menu says for it. Ask again and Branch from here come and go, and
			    their ids let the morphs match them. */}
			<div class="answer-actions">
				<button
					class="btn copy-button"
					data-variant="ghost"
					data-size="icon-sm"
					type="button"
					data-copy={text}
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
					data-speak={`answer-${entry}`}
					data-lang={spoken}
					data-code-label={t(spoken, "spokenCodeBlock")}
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
			<button
				class="btn"
				data-variant="ghost"
				data-size="icon-sm"
				type="button"
				id={`answer-${entry}-more`}
				data-answer-actions
				aria-haspopup="menu"
				aria-controls="answer-menu"
				aria-expanded="false"
				aria-label={t(language, "answerActions")}
				data-tooltip={t(language, "answerActions")}
				data-side="top"
				data-align="start"
			>
				<EllipsisIcon />
			</button>
			{retry !== undefined && <RefusalLine id={refusalId(retry)} />}
		</div>
	);
}

/**
 * The page's one menu for the answers' actions on a phone, beside the transcript rather than under each answer, where
 * it would be drawn once for every answer of the conversation. app/messages.js fills it from the buttons of the answer
 * it opens on, and each item presses its button.
 */
export function AnswerMenu({ language }: { language: Language }) {
	return (
		<ActionsMenu
			id="answer-actions"
			menu="answer-menu"
			label={t(language, "answerActions")}
			class="held-menu answer-menu"
			align="start"
			side="top"
			note=""
		>
			{null}
		</ActionsMenu>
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
 * when app/messages.js writes the server's words in it, and calm, in the amber of a limit's notice.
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
