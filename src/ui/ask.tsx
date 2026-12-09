import type { ToolCall } from "@earendil-works/pi-ai";
import { type AnswerData, answerLine, type Question, questionsOf } from "../agent/ask.ts";
import { type Language, t } from "../i18n.ts";
import { ArrowUpIcon, CheckIcon } from "./icons.tsx";

/** The person's own words for question `index`, beside its options: an answer of its own, or added to what they pick. */
function OwnAnswer({ index, language }: { index: number; language: Language }) {
	return (
		<input
			class="input"
			type="text"
			name={`t${index}`}
			placeholder={t(language, "askOther")}
			aria-label={t(language, "askOwnAnswer")}
			autocomplete="off"
		/>
	);
}

/** An option's words: its label, and the line that says what it means. */
function OptionText({ label, description }: { label: string; description?: string }) {
	return (
		<span class="ask-option-text">
			<span class="ask-label">{label}</span>
			{description !== undefined && <span class="ask-description">{description}</span>}
		</span>
	);
}

/** The key that picks option `position` of its question (app/cards.js), shown at its end where there is a keyboard. */
function keyOf(position: number): string | undefined {
	return position < 9 ? String(position + 1) : undefined;
}

function OptionKey({ position }: { position: number }) {
	const key = keyOf(position);
	return key === undefined ? null : (
		<span class="ask-key" aria-hidden="true">
			{key}
		</span>
	);
}

/**
 * A lone question with one answer: each option is a button that sends it, the way a chat offers quick replies. The
 * person's own words go in a form of their own, so pressing Enter there sends them rather than the first option.
 */
function QuickQuestion({ id, call, question, post, language }: Open & { question: Question }) {
	return (
		<div class="ask" id={id}>
			<YourTurn language={language} />
			<form data-ask hx-post={post} hx-swap="none">
				<input type="hidden" name="call" value={call} />
				<fieldset class="ask-question">
					<legend class="ask-title">{question.question}</legend>
					<div class="ask-choices">
						{question.options.map((option, position) => (
							<button
								class="ask-option"
								type="submit"
								name="q0"
								value={String(position)}
								aria-keyshortcuts={keyOf(position)}
							>
								<OptionText {...option} />
								<OptionKey position={position} />
							</button>
						))}
					</div>
				</fieldset>
			</form>
			<form class="ask-own" data-ask hx-post={post} hx-swap="none">
				<input type="hidden" name="call" value={call} />
				<OwnAnswer index={0} language={language} />
				<button
					class="btn"
					data-size="icon"
					type="submit"
					aria-label={t(language, "send")}
					data-tooltip={t(language, "send")}
					data-side="bottom"
					data-align="center"
					data-ask-send
					disabled
				>
					<ArrowUpIcon />
				</button>
			</form>
		</div>
	);
}

/**
 * Several questions, or one with several answers: options to tick, words of one's own for each, and one Send. app/composer.js
 * enables Send once something is picked or typed.
 */
function FormQuestions({ id, call, questions, post, language }: Open & { questions: readonly Question[] }) {
	return (
		<div class="ask" id={id}>
			<YourTurn language={language} />
			<form class="ask-form" data-ask hx-post={post} hx-swap="none">
				<input type="hidden" name="call" value={call} />
				{questions.map((question, index) => (
					<fieldset class="ask-question">
						<legend class="ask-title">
							{questions.length > 1 && (
								<span class="ask-progress">
									{t(language, "askProgress", { index: index + 1, count: questions.length })}
								</span>
							)}
							{question.question}
						</legend>
						{question.multiSelect && <p class="ask-hint">{t(language, "askPickAny")}</p>}
						<div class="ask-choices">
							{question.options.map((option, position) => (
								<label class="ask-option">
									<input
										class="input"
										type={question.multiSelect ? "checkbox" : "radio"}
										name={`q${index}`}
										value={String(position)}
										aria-keyshortcuts={keyOf(position)}
									/>
									<OptionText {...option} />
									<OptionKey position={position} />
								</label>
							))}
						</div>
						<OwnAnswer index={index} language={language} />
					</fieldset>
				))}
				<footer class="ask-footer">
					<button class="btn" data-size="sm" type="submit" data-ask-send disabled>
						{t(language, "send")}
					</button>
				</footer>
			</form>
		</div>
	);
}

/** What an open card needs: its element's id, its call's, and where its answer is sent. */
type Open = { id: string; call: string; post: string; language: Language };

/**
 * A question no longer taking an answer, as a record: the options it offered, the ones picked marked. Also how a
 * question shows while the model is still writing it.
 */
function AskedQuestion({
	question,
	picked,
	language,
}: {
	question: Question;
	picked: readonly string[];
	language: Language;
}) {
	return (
		<div class="ask-question">
			<p class="ask-title">{question.question}</p>
			<ul class="ask-asked">
				{question.options.map((option) => {
					const chosen = picked.includes(option.label);
					return (
						<li data-picked={chosen ? "true" : undefined}>
							<span class="ask-mark">{chosen && <CheckIcon />}</span>
							<span>
								{option.label}
								{chosen && <span class="sr-only">{` (${t(language, "askPicked")})`}</span>}
							</span>
						</li>
					);
				})}
			</ul>
		</div>
	);
}

/**
 * The questions an `ask_user` call puts to the person, as a card in its turn. While it is open (`post`, where its
 * answer goes), the person taps or ticks their answer; once they have answered, or written something else instead, it
 * stays as a record, with what they picked (`answer`) marked.
 */
export function QuestionCard({
	call,
	post,
	answer,
	language,
}: {
	call: ToolCall;
	post?: string;
	answer?: AnswerData;
	language: Language;
}) {
	const questions = questionsOf(call.arguments);
	const [only] = questions;
	if (only === undefined) {
		return null;
	}
	const id = `question-${call.id}`;
	if (post === undefined) {
		return (
			<div class="ask" id={id} data-state="closed">
				{questions.map((question, index) => (
					<AskedQuestion question={question} picked={answer?.answers[index]?.picked ?? []} language={language} />
				))}
			</div>
		);
	}
	const open = { id, call: call.id, post, language };
	return questions.length === 1 && !only.multiSelect ? (
		<QuickQuestion {...open} question={only} />
	) : (
		<FormQuestions {...open} questions={questions} />
	);
}

/** The person's answer to a card, in their bubble: what they picked and typed, under each question when there were several. */
export function AnswerLines({ data, language }: { data: AnswerData; language: Language }) {
	const several = data.answers.length > 1;
	return (
		<div class="space-y-2">
			{data.answers.map((answer) => (
				<div>
					{several && <div class="text-xs opacity-80">{answer.question}</div>}
					<div class="whitespace-pre-wrap break-words">{answerLine(answer) || t(language, "askNoAnswer")}</div>
				</div>
			))}
		</div>
	);
}

/**
 * The line atop a card that waits on the person: an amber dot and "Your turn", the attention every open card shares.
 * An answered card drops it and keeps only its record.
 */
export function YourTurn({ language }: { language: Language }) {
	return (
		<p class="ask-turn">
			<span class="ask-turn-dot" aria-hidden="true" />
			{t(language, "yourTurn")}
		</p>
	);
}
