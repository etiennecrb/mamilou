// The card of a call held for the person's approval, and the line that says what they answered.

import type { ToolCall } from "@earendil-works/pi-ai";
import type { ToolLabels } from "../agent/tool-labels.ts";
import type { ApprovalAnswer, ApprovalData, AutoAsked } from "../extensions/approvals/cards.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { upTo, withHiddenShown } from "../shared/text.ts";
import { OpenCard } from "./card.tsx";
import { Fold } from "./fold.tsx";
import { toolKind, toolLabel } from "./tool-name.ts";

/** Past this many characters, or lines, a value shows its start, and opens on the rest. */
const VALUE_SHOWN = 160;
const LINES_SHOWN = 4;

/**
 * One of a call's arguments as the card shows it, as text only, since the model wrote it: a string as it is, anything
 * else as compact JSON, with the characters a reader cannot see, and a long one folded on its start. The fold's id is
 * the call's and the argument's place, so a morph keeps it open.
 */
function ArgumentValue({ id, value }: { id: string; value: unknown }) {
	const json = typeof value !== "string";
	const text = withHiddenShown(json ? JSON.stringify(value) : value);
	const lines = text.split("\n");
	if (text.length <= VALUE_SHOWN && lines.length <= LINES_SHOWN) {
		return json ? <code class="approval-json">{text}</code> : <span>{text}</span>;
	}
	const start = upTo(lines.slice(0, LINES_SHOWN).join("\n"), VALUE_SHOWN).trimEnd();
	return (
		<Fold id={id} class="approval-fold" label={<span class="approval-start">{`${start}…`}</span>}>
			{json ? <code class="approval-json">{text}</code> : <span class="approval-text">{text}</span>}
		</Fold>
	);
}

/** A call's arguments as the card shows them: each name over its value, none for a call that sends nothing. */
function Arguments({ call }: { call: ToolCall }) {
	const args = call.arguments;
	if (typeof args !== "object" || args === null) {
		return null;
	}
	const entries = Object.entries(args as Record<string, unknown>);
	if (entries.length === 0) {
		return null;
	}
	return (
		<dl class="calendar-event approval-arguments">
			{entries.map(([key, value], index) => (
				<div>
					<dt>{withHiddenShown(key)}</dt>
					<dd>
						<ArgumentValue id={`approval-${call.id}-${index}`} value={value} />
					</dd>
				</div>
			))}
		</dl>
	);
}

/** The step a card holds: its tool's icon and name. */
function ToolLine({ call, label, class: kind }: { call: ToolCall; label: string; class: string }) {
	const { icon } = toolKind(call.name);
	return (
		<p class={`${kind} approval-tool`}>
			{icon()}
			<span>{label}</span>
		</p>
	);
}

/** The line that says what an answer was. */
const APPROVAL_LINES = {
	once: "approvalLineOnce",
	always: "approvalLineAlways",
	refuse: "approvalLineRefused",
} as const satisfies Record<ApprovalAnswer, MessageKey>;

/** The line that says what an answer was, in the bubble of who gave it, naming the step from the call's `args`. */
export function approvalLine(
	data: Pick<ApprovalData, "tool" | "answer">,
	language: Language,
	labels?: ToolLabels,
	args?: unknown,
): string {
	return t(language, APPROVAL_LINES[data.answer], { tool: toolLabel(language, data.tool, labels, args) });
}

/**
 * The card of a call held for the person's approval (`gate.ts`): the step it would take, what it would send, as text,
 * and three answers while it is open, two when auto mode asked. Closed, it keeps the call; the answer is in the bubble
 * of who gave it.
 */
export function ApprovalCard({
	call,
	post,
	auto,
	because,
	labels,
	language,
}: {
	call: ToolCall;
	/** Where an answer goes while the card is open; none once it is answered. */
	post?: string;
	/**
	 * Auto mode asked, with the guard's reason when it gave one: the card allows that call only, since it asked because
	 * of what this call carries.
	 */
	auto?: AutoAsked;
	/** Why this call asks whatever its tool's mode says: the card allows that call only. */
	because?: MessageKey;
	labels?: ToolLabels;
	language: Language;
}) {
	const id = `approval-${call.id}`;
	const label = toolLabel(language, call.name, labels, call.arguments);
	const sent = <Arguments call={call} />;
	if (post === undefined) {
		return (
			<div class="ask approval" id={id} data-state="closed">
				<div class="ask-question">
					<ToolLine call={call} label={label} class="ask-title" />
					{sent}
				</div>
			</div>
		);
	}
	return (
		<OpenCard id={id} kind="approval" call={call.id} post={post} language={language}>
			<input type="hidden" name="tool" value={call.name} />
			<fieldset class="ask-question">
				<legend class="ask-title">{t(language, "approvalTitle")}</legend>
				<ToolLine call={call} label={label} class="ask-label" />
				<p class="ask-hint">{t(language, "approvalHint")}</p>
				{auto !== undefined && (
					<p class="ask-hint">
						{auto.reason === undefined
							? t(language, "approvalAutoUnjudged")
							: t(language, "approvalAuto", { reason: auto.reason })}
					</p>
				)}
				{because !== undefined && <p class="ask-hint">{t(language, because)}</p>}
				{sent}
			</fieldset>
			<footer class="ask-footer flex-wrap">
				<button class="btn" data-variant="outline" data-size="sm" type="submit" name="answer" value="refuse">
					{t(language, "approvalRefuse")}
				</button>
				{auto === undefined && because === undefined && (
					<button class="btn" data-variant="outline" data-size="sm" type="submit" name="answer" value="always">
						{t(language, "approvalAlways")}
					</button>
				)}
				<button class="btn" data-size="sm" type="submit" name="answer" value="once">
					{t(language, "approvalOnce")}
				</button>
			</footer>
		</OpenCard>
	);
}
