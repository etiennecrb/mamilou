// What comes under an answer to act on it: copy it, hear it, ask again, branch from it; and Ask again alone, under a
// turn that failed.

import type { AssistantMessage } from "@earendil-works/pi-ai";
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
 * Under an answered turn: a button back to its start (app/transcript.js puts the question it answers at the top, where
 * following stops), then the answer's actions. A wide screen shows each as a button of its own, then a note of when the
 * answer was written and how long the work took; a phone, which has the room for two buttons, gathers them in a menu,
 * with that note atop it (the CSS shows one or the other). The work is timed from the person's message (`since`, or the
 * first request's start when the turn follows a divider instead) to the end of the last response, through every
 * response, retry and tool call between; an answer from before pi-ai measured responses gives only its time. The
 * actions: Copy answer, which copies its text (app/transcript.js), Read aloud, which reads it with a voice of the
 * device in the language it is written in (app/speech.js), Ask again, under the last answer, and Branch from here. The
 * menu, and the buttons' tooltips, open above their button, over the answer, so the last answer's do not run past the
 * transcript's end, where the composer cuts them; on a phone the menu is a sheet. With a pointer the toolbar shows on
 * hover; a touch screen, which has no hover, always shows it. Ask again refused for a limit says why beside the
 * toolbar (`RefusalLine`).
 */
export function AnswerToolbar({
	entry,
	text,
	since,
	first,
	last,
	retry,
	branch,
	language,
	timeZone,
}: {
	/** The entry its last response is, which names its menu on the page and is where a branch from it starts. */
	entry: number;
	text: string;
	since?: number;
	first: AssistantMessage;
	last: AssistantMessage;
	/** Where the message this last answer answers is asked again, and its entry, when the reader may. */
	retry?: { post: string; entry: number };
	/** Where a branch from this answer is made, when the reader may make one. */
	branch?: string;
	language: Language;
	timeZone?: string;
}) {
	const spoken = spokenLanguage(text, language);
	const ended = last.timestamp + (last.durationMs ?? 0);
	// A message is taken up before its first request; a time after it is not one to measure from.
	const started = since !== undefined && since <= first.timestamp ? since : first.timestamp;
	// A message without a time (none should lack one) says nothing of when in its menu.
	const parts: string[] = [];
	if (Number.isFinite(ended)) {
		if (last.durationMs !== undefined && Number.isFinite(started)) {
			parts.push(t(language, "workedFor", { duration: durationOf(ended - started, language) }));
		}
		const when = dateFormat(language, { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
		parts.push(when.format(ended));
	}
	// What each action does, the same as a button and as a menu item. Read aloud's names the answer it reads.
	const speakAttributes = {
		"data-speak": `answer-${entry}`,
		"data-lang": spoken,
		"data-code-label": t(spoken, "spokenCodeBlock"),
	};
	const askAttributes = retry === undefined ? undefined : retryAttributes(retry);
	const branchAttributes =
		branch === undefined
			? undefined
			: {
					"hx-post": branch,
					"hx-vals": JSON.stringify({ entry }),
					"hx-confirm": t(language, "branchQuestion"),
					"data-confirm-detail": t(language, "branchDetail"),
					"data-confirm-label": t(language, "branchConfirm"),
					"data-confirm-variant": "primary",
					"hx-disabled-elt": "this",
				};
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
				{askAttributes !== undefined && (
					<button
						class="btn"
						data-variant="ghost"
						data-size="icon-sm"
						type="button"
						id={`answer-${entry}-retry`}
						{...askAttributes}
						aria-label={t(language, "retryAnswer")}
						data-tooltip={t(language, "retryAnswer")}
						data-side="top"
					>
						<RotateCcwIcon />
					</button>
				)}
				{branchAttributes !== undefined && (
					<button
						class="btn"
						data-variant="ghost"
						data-size="icon-sm"
						type="button"
						id={`answer-${entry}-branch`}
						{...branchAttributes}
						aria-label={t(language, "branchFromHere")}
						data-tooltip={t(language, "branchFromHere")}
						data-side="top"
					>
						<GitBranchIcon />
					</button>
				)}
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
				{askAttributes !== undefined && (
					<button type="button" role="menuitem" {...askAttributes}>
						<RotateCcwIcon />
						{t(language, "retryAnswer")}
					</button>
				)}
				{branchAttributes !== undefined && (
					<button type="button" role="menuitem" {...branchAttributes}>
						<GitBranchIcon />
						{t(language, "branchFromHere")}
					</button>
				)}
			</ActionsMenu>
			{retry !== undefined && <RefusalLine id={refusalId(retry)} />}
		</div>
	);
}

/** The id of the line that says why Ask again of `retry`'s message was refused. */
const refusalId = (retry: { entry: number }) => `retry-refusal-${retry.entry}`;

/** What makes a button ask `retry`'s message again, and names the line that says why a limit refused it. */
const retryAttributes = (retry: { post: string; entry: number }) => ({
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
export function FailedRetry({ retry, language }: { retry: { post: string; entry: number }; language: Language }) {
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
