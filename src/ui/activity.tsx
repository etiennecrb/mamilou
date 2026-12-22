// The work between two things the assistant writes, as one quiet line that opens on its steps: what is under way, what
// was done, and what each step holds.

import type { ToolCall } from "@earendil-works/pi-ai";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { Child } from "hono/jsx";
import { assetOf } from "../agent/files.ts";
import { GROUP_MIN, groupId } from "../agent/steps.ts";
import { type Language, t } from "../i18n.ts";
import { AssetChip } from "./files.tsx";
import { ChevronRightIcon, Spinner } from "./icons.tsx";
import { toolKind, toolLabel } from "./tool-name.ts";
import type { Draw, StepItem } from "./turn.tsx";

/** A call's result: its text, whether it failed, and its details, which say what a map or a file shows. */
export type ToolResult = { text: string; isError: boolean; details?: unknown };

type StepStatus = "running" | "error" | "done";

/** A tool's arguments or output, cut for its card; the card says how much was left out. */
function short(value: string, language: Language, max = 2000): string {
	if (value.length <= max) {
		return value;
	}
	return `${value.slice(0, max)}\n${t(language, "toolOutputCut", { count: value.length - max })}`;
}

/**
 * What a tool call was given and returned, or has printed so far while it runs, and the asset it saved for the
 * workspace without showing it, as a small card.
 */
function ToolBody({
	call,
	result,
	output,
	conversation,
	removed,
	language,
}: {
	call: ToolCall;
	result?: ToolResult;
	/** What a running call has printed so far; the result replaces it. */
	output?: string;
	conversation?: ConversationId;
	removed?: ReadonlySet<string>;
	language: Language;
}) {
	const args = JSON.stringify(call.arguments, null, 2);
	const saved = result === undefined || result.isError ? undefined : assetOf(result.details);
	return (
		<div class="tool-body">
			{/* The pretty name is what a reader needs; the id is here when they want to know exactly what ran. */}
			<div class="font-mono text-xs break-all text-muted-foreground">{call.name}</div>
			{args !== "{}" && <pre class="tool-pre">{short(args, language)}</pre>}
			{saved?.shown === false && conversation !== undefined && (
				<AssetChip
					id={`asset-${call.id}`}
					conversation={conversation}
					details={saved}
					removed={removed}
					language={language}
				/>
			)}
			{result !== undefined && <pre class="tool-pre">{short(result.text, language)}</pre>}
			{result === undefined && output && <pre class="tool-pre">{short(output, language, 4000)}</pre>}
		</div>
	);
}

/** A thought is under way while it is written; a tool call, until its result comes back. */
function stepStatus(step: StepItem, draw: Draw): StepStatus {
	if (step.part.type === "thinking") {
		return step.streaming ? "running" : "done";
	}
	const result = draw.results.get(step.part.id);
	if (result === undefined) {
		return "running";
	}
	return result.isError ? "error" : "done";
}

function stepLabel(step: StepItem, draw: Draw): string {
	return step.part.type === "thinking"
		? t(draw.language, "thinking")
		: toolLabel(draw.language, step.part.name, draw.labels, step.part.arguments);
}

function ErrorBadge({ language }: { language: Language }) {
	return (
		<span class="badge" data-variant="destructive">
			{t(language, "toolError")}
		</span>
	);
}

/** What a step holds, in full: the thought, or what the tool was given and returned. */
function StepBody({ step, draw }: { step: StepItem; draw: Draw }) {
	const part = step.part;
	if (part.type === "thinking") {
		return <div class="activity-thought-text">{part.thinking}</div>;
	}
	return (
		<ToolBody
			call={part}
			result={draw.results.get(part.id)}
			output={draw.output?.get(part.id)}
			conversation={draw.conversation}
			removed={draw.removed}
			language={draw.language}
		/>
	);
}

/**
 * One step on an open group's line, as a row that opens in place on what it holds: its name, and for a tool call
 * whether it failed; done is how steps end, so it goes unsaid. What a step holds stays inside,
 * never on its line. The step under way shimmers. app/transcript.js keeps the rows the reader opened open for the tab's session.
 */
function StepRow({ step, draw, working }: { step: StepItem; draw: Draw; working: boolean }) {
	const status = stepStatus(step, draw);
	return (
		<details class="activity-step" id={step.id}>
			<summary>
				<span class={working && status === "running" ? "activity-step-label label-shimmer" : "activity-step-label"}>
					{stepLabel(step, draw)}
				</span>
				{status === "error" && <ErrorBadge language={draw.language} />}
				<ChevronRightIcon />
			</summary>
			<StepBody step={step} draw={draw} />
		</details>
	);
}

/**
 * The icons of the kinds of tool a group of steps called, in the order first called, at most three, so its line says
 * at a glance what the work touched: the web, a map, the calendar, a note. Thinking has none; an unknown tool a plug.
 */
function ToolIcons({ steps }: { steps: readonly StepItem[] }) {
	const kinds = new Map<string, () => Child>();
	for (const step of steps) {
		if (step.part.type !== "toolCall") {
			continue;
		}
		const { kind, icon } = toolKind(step.part.name);
		if (!kinds.has(kind)) {
			kinds.set(kind, icon);
		}
	}
	if (kinds.size === 0) {
		return null;
	}
	return (
		<span class="activity-icons" aria-hidden="true">
			{[...kinds.values()].slice(0, 3).map((icon) => icon())}
		</span>
	);
}

/**
 * The work between two things the assistant writes, one step or several, as one quiet line that opens on its steps, or
 * straight on what a single step holds. While the run is on it (`working`), the line spins and says what is under way,
 * shimmering: "Thinking…", the tool that runs, "Thinking…" again between two steps while the model starts its next
 * response, or the retry. Once done, it names a group by the recap the model wrote for it, or by its latest step until
 * then, and a single step by itself, with its output's size for a tool. What the steps hold stays inside, never on the
 * line. A group says how many steps it holds and how many failed, so a failure is never folded out of sight. A recap
 * wraps across the line's width, the counts following its last words. The id comes from the first step, so the block
 * stays the same, open or closed, while the run adds steps and when it moves from the live part to the transcript.
 */
export function Activity({ steps, draw, working }: { steps: StepItem[]; draw: Draw; working: boolean }) {
	const [first] = steps;
	const latest = steps.at(-1);
	if (first === undefined || latest === undefined) {
		return null;
	}
	const { language } = draw;
	const id = groupId(first.id);
	const latestStatus = stepStatus(latest, draw);
	let label = stepLabel(latest, draw);
	if (working) {
		const running = latestStatus === "running";
		if (draw.retry !== undefined) {
			label = t(language, "retrying", { error: draw.retry });
		} else if (!running || latest.part.type === "thinking") {
			label = t(language, "thinkingNow");
		} else {
			label = t(language, "runningTool", { name: label });
		}
	}
	const failedLast = !working && latestStatus === "error";
	const failed = steps.filter((step) => stepStatus(step, draw) === "error").length;
	const recap = working ? undefined : draw.recaps?.get(id);
	const counts = steps.length >= GROUP_MIN && (
		<span class="activity-counts">
			<span>{t(language, "stepCount", { count: steps.length })}</span>
			{failed > 0 && !(failedLast && failed === 1) && (
				<span class="text-destructive">{t(language, "stepsFailed", { count: failed })}</span>
			)}
		</span>
	);
	return (
		<details class="activity" id={id}>
			<summary>
				{working ? <Spinner /> : <ToolIcons steps={steps} />}
				{recap === undefined ? (
					<>
						<span class={working ? "activity-label label-shimmer" : "activity-label"}>{label}</span>
						{counts}
					</>
				) : (
					<span class="activity-recap">
						{recap}
						{counts}
					</span>
				)}
				{failedLast && <ErrorBadge language={language} />}
				<ChevronRightIcon />
			</summary>
			<div class="activity-steps">
				{steps.length < GROUP_MIN ? (
					<StepBody step={latest} draw={draw} />
				) : (
					steps.map((step) => <StepRow step={step} draw={draw} working={working} />)
				)}
			</div>
		</details>
	);
}
