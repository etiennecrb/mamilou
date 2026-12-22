import type { Hono } from "hono";
import { QUESTIONS_MAX, type Reply } from "../../agent/ask.ts";
import { CREATE_MAX } from "../../agent/calendar.ts";
import { UnknownEntry } from "../../agent/model-choice.ts";
import { type Env, field, languageOf, MAX_MESSAGE, me, numberParam, onConversation, wholeNumber } from "../http.ts";

/** The call a card's form answers: a provider's own call ID, only ever compared with the ones stored. */
function callOf(form: Record<string, unknown>): string | undefined {
	const call = form.call;
	return typeof call === "string" && /^[\x21-\x7e]{1,512}$/.test(call) ? call : undefined;
}

/**
 * What a question card's form posts: the call that asked, and for each question (`q0`, `t0`, … `q3`, `t3`) the
 * positions of the options picked and the words typed. `undefined` when a field is malformed or too long.
 */
function readAnswer(form: Record<string, unknown>): { call: string; reply: Reply } | undefined {
	const call = callOf(form);
	if (call === undefined) {
		return undefined;
	}
	const picked: number[][] = [];
	const texts: string[] = [];
	for (let index = 0; index < QUESTIONS_MAX; index++) {
		const values = [form[`q${index}`] ?? []].flat();
		if (!values.every((value) => typeof value === "string" && /^\d$/.test(value))) {
			return undefined;
		}
		picked.push(values.map(Number));
		const text = form[`t${index}`] ?? "";
		if (typeof text !== "string" || text.length > MAX_MESSAGE) {
			return undefined;
		}
		texts.push(text);
	}
	return { call, reply: { picked, texts } };
}

/**
 * What the person answers in a turn, which becomes their next message: a question's card, a request to read the
 * library, a held step, a change to the calendar, a schedule. And the chips under an answer, for the notes it changed.
 */
export function cardRoutes(app: Hono<Env>): void {
	// An answer to a question card, which becomes the person's next message. A question no longer open (answered
	// elsewhere, or followed by another message) is a conflict; the card the stream sends meanwhile says it is closed.
	app.post(
		"/c/:id/answers",
		onConversation(async (c, conversation) => {
			const answer = readAnswer(await c.req.parseBody({ all: true }));
			if (answer === undefined) {
				return c.text("Bad answer", 400);
			}
			const result = await me(c).answer(conversation, answer.call, answer.reply, languageOf(c));
			if (result === "closed") {
				return c.text("Question closed", 409);
			}
			if (result === "empty") {
				return c.text("No answer", 400);
			}
			return c.body(null, 204);
		}),
	);

	// An answer to a request to read the library: the files ticked, allowed or not. The app lists those it allows for the
	// conversation before the answer goes, never the model. A request no longer open is a conflict, as for a question.
	app.post(
		"/c/:id/grants",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody({ all: true });
			const call = callOf(form);
			const paths = [form.path ?? []].flat();
			const decision = form.decision;
			if (
				call === undefined ||
				(decision !== "allow" && decision !== "deny") ||
				paths.length > 20 ||
				!paths.every((path) => typeof path === "string" && path.length <= 512)
			) {
				return c.text("Bad answer", 400);
			}
			const result = await me(c).grant(conversation, call, paths as string[], decision === "allow", languageOf(c));
			return result === "closed" ? c.text("Request closed", 409) : c.body(null, 204);
		}),
	);

	// An answer on the card of a call held for approval, anyone's who writes in the conversation: this call once, the tool
	// for the rest of the conversation, or neither. The app records it before the answer goes, never the model. A card no
	// longer open is a conflict, as for a question.
	app.post(
		"/c/:id/approvals",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody();
			const call = callOf(form);
			const tool = field(form, "tool");
			const answer = field(form, "answer");
			if (call === undefined || tool === "" || (answer !== "once" && answer !== "always" && answer !== "refuse")) {
				return c.text("Bad answer", 400);
			}
			const result = await me(c).approve(conversation, call, tool, answer, languageOf(c));
			return result === "closed" ? c.text("Card closed", 409) : c.body(null, 204);
		}),
	);

	// A tool allowed for the rest of the conversation, taken back from its panel: its next call asks again.
	app.post(
		"/c/:id/approvals/revoke",
		onConversation(async (c, conversation) => {
			await me(c).revoke(conversation.id, field(await c.req.parseBody(), "tool"));
			return c.body(null, 204);
		}),
	);

	// A decision on a proposed change to the calendar: the events ticked, approved or not. The app writes the change
	// itself, as the card showed it, never the model. A card no longer open is a conflict, as for a question.
	app.post(
		"/c/:id/calendar",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody({ all: true });
			const call = callOf(form);
			const picks = [form.pick ?? []].flat();
			const decision = form.decision;
			if (
				call === undefined ||
				(decision !== "approve" && decision !== "refuse") ||
				picks.length > CREATE_MAX ||
				!picks.every((pick) => typeof pick === "string" && /^\d{1,2}$/.test(pick))
			) {
				return c.text("Bad decision", 400);
			}
			const picked = decision === "approve" ? picks.map(Number) : [];
			const result = await me(c).decideCalendar(conversation, call, picked, languageOf(c));
			return result === "closed" ? c.text("Proposal closed", 409) : c.body(null, 204);
		}),
	);

	// A decision on a proposed schedule: approved, for the person or the family, on an entry of MODELS, or not. The app
	// writes the schedule itself, as the card showed it, never the model. A card no longer open is a conflict, as for a
	// question. The entry is the one the card showed or the person chose, empty to follow `default`; a card without one
	// takes the conversation's. A name that is no entry is a forged or stale request.
	app.post(
		"/c/:id/schedule",
		onConversation(async (c, conversation) => {
			const form = await c.req.parseBody();
			const call = callOf(form);
			const decision = form.decision;
			if (call === undefined || (decision !== "approve" && decision !== "refuse")) {
				return c.text("Bad decision", 400);
			}
			const family = form.family === undefined ? undefined : form.family === "1";
			const entry = form.entry === undefined ? undefined : field(form, "entry") || null;
			let result: "sent" | "closed";
			try {
				result = await me(c).decideSchedule(conversation, call, decision === "approve", family, languageOf(c), entry);
			} catch (error) {
				if (error instanceof UnknownEntry) {
					return c.text("No such model", 400);
				}
				throw error;
			}
			return result === "closed" ? c.text("Proposal closed", 409) : c.body(null, 204);
		}),
	);

	// An answer's edit of a note undone from its chip under the answer, or done again: the note's version from before it,
	// or the one it made, put back. The chip names the revision it was drawn at, and a note changed since is a conflict;
	// the stream sends the transcript again, which shows the chip's new state.
	app.post(
		"/c/:id/notes/:note/undo",
		onConversation(async (c, conversation) => {
			const note = numberParam(c, "note");
			const form = await c.req.parseBody();
			const before = field(form, "before") === "" ? undefined : wholeNumber(field(form, "before"));
			const after = wholeNumber(field(form, "after"));
			const seen = wholeNumber(field(form, "seen"));
			const action = field(form, "action");
			if (
				note === undefined ||
				after === undefined ||
				seen === undefined ||
				(field(form, "before") !== "" && before === undefined) ||
				(action !== "undo" && action !== "redo")
			) {
				return c.text("Bad request", 400);
			}
			const edit = before === undefined ? { after } : { before, after };
			await me(c).undoEdit(conversation.id, note, edit, seen, action === "redo");
			return c.body(null, 204);
		}),
	);

	// A note an answer started given to the family from its chip, by its owner, who confirmed as on the Notes page. The
	// chip names the revision it was drawn at, and a note changed since, or no longer theirs to give, is a conflict; the
	// stream sends the transcript again, whose chip no longer offers it.
	app.post(
		"/c/:id/notes/:note/share",
		onConversation(async (c, conversation) => {
			const note = numberParam(c, "note");
			const seen = wholeNumber(field(await c.req.parseBody(), "seen"));
			if (note === undefined || seen === undefined) {
				return c.text("Bad request", 400);
			}
			await me(c).shareNote(conversation.id, note, seen);
			return c.body(null, 204);
		}),
	);
}
