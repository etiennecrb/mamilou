// A fake model for local development and tests: no API key, no cost, deterministic.
// It thinks briefly, streams a Markdown answer, and calls the current_time tool when asked about the time; asked to
// check it twice, it thinks and calls the tool twice before answering, which makes a group of steps. Asked about a
// skill, it loads the one the message names, or the first the skills section lists. Told to ask, it asks a question
// with ask_user (several, told to ask questions), and reads the answer back. Told to "remember that …", it saves that
// in Family; asked to "add … to my … list", it adds it to the note the index names, or starts one, and asked to "show
// my … list", it shows that note in its answer with show_note. Told to "search notes for …", it searches their text
// with note_search and reads the result back; asked "what did I say about …", it searches past conversations for it
// with conversation_search and reads the result back. Asked to make a plan, it sets a plan of three steps with
// update_plan and works through them, reading the clock for each. It tidies a project's summary by saying it again, and
// describes a library file by its name. Asked to add something to the calendar, when it has one, it proposes two
// events, a repeating one and an all-day one, and reads the decision back. Told to "schedule: …", it proposes a daily
// task at 07:30 whose prompt is what follows; told to "change the schedule" or "delete the schedule", it proposes
// moving the first one its index lists to 08:00, until a day, or deleting it. A routine's run told to "say nothing"
// ends with nothing_to_report, and one told it is "done" pauses its routine. Told to "look up …", it uses the faux MCP
// server's tool when a conversation has its connector: it searches for the tool first with tool_search, unless it found
// it before, then calls it, found or not, and reads the answer back. Told to "look up … without searching", it calls
// the tool at once, and searches only when the answer says where. With the faux apps service as the family's
// (`dev-apps.ts`), told to "add … to the <name> app", it adds it there with a program that calls the app's add_item,
// told to "show the <name> app", it shows the app's list screen, and told to "build the <name> app", or the
// <owner>/<name> app, it loads the creating-apps skill, then publishes the app with build_app. With that service as a
// connector the owner added, it searches for the tool to add or show with first. Told to "fail", it ends its answer
// with an error before writing anything.
import { contentText, type Message } from "@earendil-works/pi-ai";
import {
	type FauxResponseFactory,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxThinking,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { GUARD_PROMPT } from "../extensions/approvals/guard.ts";
import { CALENDAR_CREATE_TOOL, CALENDAR_PROPOSAL_TOOLS } from "../extensions/calendar/calendar-model.ts";
import { CREATING_APPS_SKILL } from "../extensions/cliquet-apps/apps-model.ts";
import { CONNECTOR_SENTENCE_PROMPT } from "../extensions/connectors/connector-sentence.ts";
import { TOOL_SEARCH_TOOL } from "../extensions/connectors/tool-search.ts";
import { CONVERSATION_SEARCH_TOOL } from "../extensions/conversations/conversation-search.ts";
import { RECAP_PROMPT } from "../extensions/conversations/recap.ts";
import { TITLE_PROMPT } from "../extensions/conversations/title.ts";
import { FILE_DESCRIPTION_PROMPT } from "../extensions/library/describing.ts";
import { SHOW_NOTE_TOOL } from "../extensions/notes/excerpt.ts";
import { NOTE_EDIT_TOOL, NOTE_SEARCH_TOOL } from "../extensions/notes/note-model.ts";
import { SUMMARY_PROMPT } from "../extensions/notes/project-summary.ts";
import { PLAN_TOOL, type PlanStep } from "../extensions/plan/plan.ts";
import { ASK_TOOL } from "../extensions/questions/ask.ts";
import {
	NOTHING_TO_REPORT_TOOL,
	SCHEDULE_DELETE_TOOL,
	SCHEDULE_PAUSE_TOOL,
	SCHEDULE_PROPOSE_TOOL,
} from "../extensions/routines/routines.ts";
import { SKILL_TOOL } from "../extensions/skills/skills.ts";
import { APPS_SERVICE } from "../i18n.ts";
import { mcpToolName } from "../shared/mcp-names.ts";
import { withoutContext } from "../shared/text.ts";
import { TOOL_LABEL_PROMPT, toolId } from "./tool-labels.ts";
import { CURRENT_TIME_TOOL } from "./tools.ts";

/** The leading system message's text: its content, then its sections (a conversation's prompt is all sections). */
function systemText(messages: readonly Message[]): string {
	for (const message of messages) {
		if (message.role === "system") {
			const sections = Object.values(message.sections ?? {}).filter((text) => text !== null);
			return [contentText(message.content), ...sections].join("\n");
		}
	}
	return "";
}

/**
 * The notes' index, `[title, id]` for each line, as it is now: a note saved since the conversation began is listed in
 * a later system message, which the section that changed comes in.
 */
function notesIndex(messages: readonly Message[]): [string, string][] {
	return messages
		.filter((message) => message.role === "system")
		.flatMap((message) => [...systemText([message]).matchAll(/^- (.+?) \(#(\d+)/gm)])
		.map((match) => [match[1] ?? "", match[2] ?? ""]);
}

/** The names of the tools offered now: those added, and not removed since. */
function offeredTools(messages: readonly Message[]): Set<string> {
	const offered = new Set<string>();
	for (const message of messages) {
		if (message.role === "system") {
			for (const tool of message.toolsAdded ?? []) {
				offered.add(tool.name);
			}
			for (const tool of message.toolsRemoved ?? []) {
				offered.delete(tool.name);
			}
		}
	}
	return offered;
}

/** The results of the tools called since the person's last message, oldest first. */
function resultsSinceLastUser(messages: readonly Message[]): string[] {
	const results: string[] = [];
	for (const message of messages.toReversed()) {
		if (message.role === "user") {
			break;
		}
		if (message.role === "toolResult") {
			results.unshift(contentText(message.content));
		}
	}
	return results;
}

/** Whether tool `name` was called since the person's last message. */
function calledSinceLastUser(messages: readonly Message[], name: string): boolean {
	for (const message of messages.toReversed()) {
		if (message.role === "user") {
			break;
		}
		if (message.role === "toolResult" && message.toolName === name) {
			return true;
		}
	}
	return false;
}

/** What the person's last message says. */
function lastUserText(messages: readonly Message[]): string {
	for (const message of messages.toReversed()) {
		if (message.role !== "user") {
			continue;
		}
		return withoutContext(contentText(message.content));
	}
	return "";
}

/**
 * The fake model as `faux-1`, or as each of `ids`, all answering alike but for the ID its default answer names: a test
 * tells the roles apart by the ID, and a person trying the composer's models by hand by the answer.
 */
export function devModelProvider(ids?: readonly string[]) {
	const faux = fauxProvider({
		tokensPerSecond: 80,
		tokenSize: { min: 2, max: 6 },
		...(ids === undefined ? {} : { models: ids.map((id) => ({ id })) }),
	});
	let calls = 0;
	const reply: FauxResponseFactory = (context, _options, _state, model) => {
		// Keep one response queued at all times, so the fake model never runs dry.
		faux.appendResponses([reply]);
		const messages = context.messages;
		// A prompt section that changed, as the notes do after a save, comes as a system message after the tool's result.
		const last = messages.findLast((message) => message.role !== "system");
		const question = lastUserText(messages);
		// In a shared conversation, a message starts with its writer's name.
		const asked = question.trim().replace(/^[^:\n]{1,40}:\s+/, "");
		// A title request is answered like a model would, so the sidebar shows the model path with no API key.
		if (systemText(messages).includes(TITLE_PROMPT)) {
			const words = lastUserText(messages).replace(/\s+/g, " ").trim().split(" ").slice(0, 4).join(" ");
			return fauxAssistantMessage(`Dev title: ${words}`);
		}
		// The guard's request: a call whose arguments say "block" is blocked, "ask" asks, anything else is allowed.
		if (systemText(messages).includes(GUARD_PROMPT)) {
			const args = /<arguments>\n([\s\S]*)\n<\/arguments>/.exec(lastUserText(messages))?.[1] ?? "";
			const decision = (["block", "ask"] as const).find((word) => args.includes(word)) ?? "allow";
			return fauxAssistantMessage(JSON.stringify({ decision, reason: `Dev guard: ${decision}` }));
		}
		// A recap request gets a recap that says how many steps it was given.
		if (systemText(messages).includes(RECAP_PROMPT)) {
			const steps = lastUserText(messages)
				.split("\n")
				.filter((line) => line.startsWith("- ")).length;
			return fauxAssistantMessage(`Dev recap: ${steps} steps`);
		}
		// A project's summary is tidied by saying it again, and a file is described by its name.
		if (systemText(messages).includes(SUMMARY_PROMPT)) {
			const summary = /^Summary: (.*)$/m.exec(lastUserText(messages))?.[1]?.trim() ?? "";
			return fauxAssistantMessage(`Dev summary: ${summary}`);
		}
		if (systemText(messages).includes(CONNECTOR_SENTENCE_PROMPT)) {
			const sentence = /^Sentence: (.*)$/m.exec(lastUserText(messages))?.[1]?.trim() ?? "";
			return fauxAssistantMessage(`Dev sentence: ${sentence}`);
		}
		if (systemText(messages).includes(FILE_DESCRIPTION_PROMPT)) {
			const name = /^File name: (.*)$/m.exec(lastUserText(messages))?.[1]?.trim() ?? "";
			return fauxAssistantMessage(`Dev description of ${name}.`);
		}
		if (systemText(messages).includes(TOOL_LABEL_PROMPT)) {
			const labels: Record<string, { en: string; fr: string }> = {};
			for (const line of lastUserText(messages).split("\n")) {
				const name = /^- (\S+):/.exec(line)?.[1];
				if (name === undefined) {
					continue;
				}
				const words = toolId(name).replaceAll("_", " ");
				labels[name] = { en: `Dev ${words}`, fr: `Dev : ${words}` };
			}
			return fauxAssistantMessage(JSON.stringify(labels));
		}
		// An answer to a question card, its call's result, quotes each question (`answerText`).
		if (last?.role === "toolResult" && last.toolName === ASK_TOOL) {
			const answer = withoutContext(contentText(last.content));
			return fauxAssistantMessage([fauxThinking("The person answered."), fauxText(`Noted:\n\n${answer}`)]);
		}
		// So does what became of a change to the calendar, or of one the person refused, its call's result too.
		if (last?.role === "toolResult" && CALENDAR_PROPOSAL_TOOLS.has(last.toolName)) {
			return fauxAssistantMessage([
				fauxThinking("The person decided."),
				fauxText(`Noted:\n\n${contentText(last.content)}`),
			]);
		}
		// A decision on a routine card says what became of it (`routineDecisionText`).
		if (/^I (approved|did not approve)/.test(question)) {
			return fauxAssistantMessage([fauxThinking("The person decided."), fauxText(`Noted:\n\n${question}`)]);
		}
		if (
			/\b(add|ajoute)\b.*\b(calendar|agenda)\b/i.test(question) &&
			systemText(messages).includes(CALENDAR_CREATE_TOOL)
		) {
			calls += 1;
			const events: Record<string, string | string[]>[] = [
				{
					title: "Swimming",
					start: "2026-12-02T18:00",
					end: "2026-12-02T19:00",
					location: "Piscine Pontoise",
					recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=WE"],
				},
				{ title: "School holidays", start: "2026-12-19", end: "2027-01-03" },
			];
			return fauxAssistantMessage(
				[
					fauxThinking("Only the person can change the calendar."),
					fauxText("Here is what I would add."),
					fauxToolCall(CALENDAR_CREATE_TOOL, { events }, { id: `dev-call-${calls}` }),
				],
				{ stopReason: "toolUse" },
			);
		}
		const routine = /^schedule:?\s*(.*)$/is.exec(question.trim());
		if (routine !== null && systemText(messages).includes(SCHEDULE_PROPOSE_TOOL)) {
			calls += 1;
			const prompt = routine[1]?.trim() || "What time is it?";
			return fauxAssistantMessage(
				[
					fauxThinking("A task at a set time: the person approves it on a card."),
					fauxText("Every morning at 7:30, I can do this for you."),
					fauxToolCall(
						SCHEDULE_PROPOSE_TOOL,
						{ title: "Dev schedule", prompt, repeat: "daily", time: "07:30" },
						{ id: `dev-call-${calls}` },
					),
				],
				{ stopReason: "toolUse" },
			);
		}
		const firstListed = /^- #(\d+) /m.exec(systemText(messages))?.[1];
		const routineChange = /\b(change|delete) the schedule\b/i.exec(question)?.[1]?.toLowerCase();
		if (routineChange !== undefined && firstListed !== undefined && last?.role !== "toolResult") {
			calls += 1;
			const call =
				routineChange === "delete"
					? fauxToolCall(SCHEDULE_DELETE_TOOL, { schedule: Number(firstListed) }, { id: `dev-call-${calls}` })
					: fauxToolCall(
							SCHEDULE_PROPOSE_TOOL,
							{ schedule: Number(firstListed), time: "08:00", until: "2099-12-31" },
							{ id: `dev-call-${calls}` },
						);
			return fauxAssistantMessage([fauxText(`Here is what I would do to #${firstListed}.`), call], {
				stopReason: "toolUse",
			});
		}
		if (
			/\bdone\b/i.test(question) &&
			systemText(messages).includes(SCHEDULE_PAUSE_TOOL) &&
			last?.role !== "toolResult"
		) {
			calls += 1;
			return fauxAssistantMessage(
				[
					fauxText("Its job is done."),
					fauxToolCall(SCHEDULE_PAUSE_TOOL, { reason: "Dev: done" }, { id: `dev-call-${calls}` }),
				],
				{ stopReason: "toolUse" },
			);
		}
		if (/\bsay nothing\b/i.test(question) && systemText(messages).includes(NOTHING_TO_REPORT_TOOL)) {
			calls += 1;
			return fauxAssistantMessage(
				[
					fauxThinking("Nothing worth telling."),
					fauxToolCall(NOTHING_TO_REPORT_TOOL, { reason: "Dev: nothing new" }, { id: `dev-call-${calls}` }),
				],
				{ stopReason: "toolUse" },
			);
		}
		if (/\b(ask me|demande-moi)\b/i.test(question)) {
			calls += 1;
			const room = {
				question: "Which room should we start with?",
				options: [
					{ label: "Kitchen", description: "The most used, so the most to gain" },
					{ label: "Bathroom", description: "The smallest: done in an afternoon" },
					{ label: "Living room", description: "Where everyone ends up in the evening" },
				],
			};
			const days = {
				question: "Which days suit you?",
				options: [{ label: "Saturday" }, { label: "Sunday" }, { label: "A weekday evening" }],
				multiSelect: true,
			};
			const several = /\bquestions\b/i.test(question);
			return fauxAssistantMessage(
				[
					fauxThinking("Only the person can choose."),
					fauxText(several ? "A few things to settle first." : "One thing to settle first."),
					fauxToolCall(ASK_TOOL, { questions: several ? [room, days] : [room] }, { id: `dev-call-${calls}` }),
				],
				{ stopReason: "toolUse" },
			);
		}
		const recalled = /^what\s+did\s+(?:I|we|\w+)\s+(?:say|write)\s+about\s+(.+?)\s*\??$/i.exec(asked)?.[1];
		if (recalled !== undefined && last?.role === "user") {
			calls += 1;
			return fauxAssistantMessage(
				[
					fauxThinking("It was said in another conversation: search past conversations."),
					fauxToolCall(CONVERSATION_SEARCH_TOOL, { pattern: recalled, fixed: true }, { id: `dev-call-${calls}` }),
				],
				{ stopReason: "toolUse" },
			);
		}
		if (last?.role === "toolResult" && last.toolName === CONVERSATION_SEARCH_TOOL) {
			return fauxAssistantMessage(
				last.isError
					? `That didn't work: ${contentText(last.content)}`
					: `In past conversations:\n\n${contentText(last.content)}`,
			);
		}
		const searched = /^search\s+(?:the\s+|my\s+|our\s+)?notes\s+for\s+(.+?)\.?$/i.exec(asked)?.[1];
		if (searched !== undefined && last?.role === "user") {
			calls += 1;
			return fauxAssistantMessage(
				[
					fauxThinking("It may already be written somewhere: search the notes first."),
					fauxToolCall(NOTE_SEARCH_TOOL, { pattern: searched }, { id: `dev-call-${calls}` }),
				],
				{ stopReason: "toolUse" },
			);
		}
		if (last?.role === "toolResult" && last.toolName === NOTE_SEARCH_TOOL) {
			return fauxAssistantMessage(
				last.isError
					? `That didn't work: ${contentText(last.content)}`
					: `In your notes:\n\n${contentText(last.content)}`,
			);
		}
		if (/\b(twice|deux fois)\b/i.test(question)) {
			const readings = resultsSinceLastUser(messages);
			if (readings.length < 2) {
				calls += 1;
				return fauxAssistantMessage(
					[
						fauxThinking(readings.length === 0 ? "Read the clock once." : "Read it again, to compare."),
						fauxToolCall(CURRENT_TIME_TOOL, {}, { id: `dev-call-${calls}` }),
					],
					{ stopReason: "toolUse" },
				);
			}
			return fauxAssistantMessage([
				fauxThinking("Both readings agree."),
				fauxText(`I checked twice: it is **${readings.at(-1)}**.`),
			]);
		}
		if (/\b(make a plan|fais un plan)\b/i.test(question)) {
			// Each step is a plan update, then a reading of the clock: the plan moves on after every reading.
			const done = resultsSinceLastUser(messages).length;
			const names = ["Read the clock", "Read it again", "Compare the readings"];
			const plan = (completed: number): PlanStep[] =>
				names.map((step, index) => {
					if (index < completed) {
						return { step, status: "completed" };
					}
					return { step, status: index === completed ? "in_progress" : "pending" };
				});
			if (done > names.length * 2) {
				return fauxAssistantMessage([fauxThinking("Every step is done."), fauxText("Done: all three steps.")]);
			}
			calls += 1;
			const call =
				done % 2 === 0
					? fauxToolCall(PLAN_TOOL, { steps: plan(done / 2) }, { id: `dev-call-${calls}` })
					: fauxToolCall(CURRENT_TIME_TOOL, {}, { id: `dev-call-${calls}` });
			return fauxAssistantMessage([fauxThinking(`Step ${Math.floor(done / 2) + 1}.`), call], {
				stopReason: "toolUse",
			});
		}
		if (/\b(skills?|compétences?)\b/i.test(question)) {
			const loaded = resultsSinceLastUser(messages);
			if (loaded.length > 0) {
				return fauxAssistantMessage(`Loaded it: _${loaded[0]?.split("\n")[0]}_`);
			}
			const listed = [...systemText(messages).matchAll(/^- ([a-z0-9-]+): /gm)].map((match) => match[1] ?? "");
			const name = listed.find((candidate) => question.toLowerCase().includes(candidate)) ?? listed[0];
			if (name !== undefined) {
				calls += 1;
				return fauxAssistantMessage(
					[
						fauxThinking(`The ${name} skill covers this.`),
						fauxToolCall(SKILL_TOOL, { name }, { id: `dev-call-${calls}` }),
					],
					{ stopReason: "toolUse" },
				);
			}
		}
		if (last?.role === "toolResult" && last.toolName === SHOW_NOTE_TOOL) {
			return fauxAssistantMessage(
				last.isError ? `That didn't work: ${contentText(last.content)}` : "Tick what is done.",
			);
		}
		// Told to look a word up, it calls the faux MCP server's tool (`dev-mcp.ts`) when a conversation has its connector.
		// Its section names the connector, which is the namespace of the tool's name and the word to search with.
		const dictionary = /<mcp-([a-z0-9]+)>[^<]*The faux dictionary/.exec(systemText(messages))?.[1];
		const lookup = dictionary === undefined ? undefined : mcpToolName(dictionary, "lookup_word");
		const looking = /^look\s+up\s+(.+?)(\s+without\s+searching)?\.?$/i.exec(question.trim());
		const word = looking?.[1];
		// An added connector's tools are in no request until a search found them (`tool-search.ts`).
		const searches = offeredTools(messages).has(TOOL_SEARCH_TOOL);
		const search = (query: string) => {
			calls += 1;
			return fauxAssistantMessage([fauxToolCall(TOOL_SEARCH_TOOL, { query }, { id: `dev-call-${calls}` })], {
				stopReason: "toolUse",
			});
		};
		// A tool no request offers yet is searched for first, once: the call comes after the search, found or not, and
		// one that may not be found is refused as it was before.
		const unfound = (name: string) => last?.role === "user" && searches && !offeredTools(messages).has(name);
		const asking = last?.role === "user" || (last?.role === "toolResult" && last.toolName === TOOL_SEARCH_TOOL);
		if (last?.role === "toolResult" && last.toolName.endsWith("__lookup_word")) {
			// Told where to search for a tool it called too early, it searches, once.
			const told = last.isError ? /query "([^"]+)"/.exec(contentText(last.content))?.[1] : undefined;
			if (told !== undefined && searches && !calledSinceLastUser(messages, TOOL_SEARCH_TOOL)) {
				return search(told);
			}
			return fauxAssistantMessage(
				last.isError
					? `That didn't work: ${contentText(last.content)}`
					: `The dictionary says: ${contentText(last.content)}`,
			);
		}
		// The family's apps: the faux Cliquet's section names the connector, which is the namespace of its tools.
		const service = new RegExp(`<mcp-([a-z0-9-]+)>[^<]*${APPS_SERVICE} keeps the person's apps`).exec(
			systemText(messages),
		)?.[1];
		if (last?.role === "toolResult" && service !== undefined && last.toolName.startsWith(mcpToolName(service, ""))) {
			return fauxAssistantMessage(
				last.isError
					? `${APPS_SERVICE} refused: ${contentText(last.content)}`
					: `Done in the app: ${contentText(last.content)}`,
			);
		}
		// Told to "build the <name> app", or the <owner>/<name> app, it loads the creating-apps skill, unless the builder's
		// tools are offered already, then publishes the app with build_app; when the skill brings none, it reads its answer
		// back.
		const building = /^build\s+the\s+((?:[a-z0-9-]+\/)?[a-z0-9-]+)\s+app\.?$/i.exec(asked);
		if (
			service !== undefined &&
			building !== null &&
			(last?.role === "user" || (last?.role === "toolResult" && last.toolName === SKILL_TOOL))
		) {
			const build = mcpToolName(service, "build_app");
			calls += 1;
			if (offeredTools(messages).has(build)) {
				const code = `builder.publish("first version of ${building[1] ?? ""}")`;
				return fauxAssistantMessage(
					[fauxToolCall(build, { app: building[1] ?? "", code }, { id: `dev-call-${calls}` })],
					{
						stopReason: "toolUse",
					},
				);
			}
			if (last?.role === "toolResult") {
				// What loading the skill brought, its last paragraph, says why: the skill's text itself would be long to
				// stream.
				return fauxAssistantMessage(`No app made: ${contentText(last.content).split("\n\n").at(-1)}`);
			}
			return fauxAssistantMessage(
				[fauxToolCall(SKILL_TOOL, { name: CREATING_APPS_SKILL }, { id: `dev-call-${calls}` })],
				{
					stopReason: "toolUse",
				},
			);
		}
		const adding = /^add\s+(.+?)\s+to\s+the\s+([a-z0-9-]+)\s+app\.?$/i.exec(asked);
		const showing = /^show\s+the\s+([a-z0-9-]+)\s+app\.?$/i.exec(asked);
		const filing = /^send\s+a\s+file\s+to\s+([a-z_]+)\s+in\s+the\s+([a-z0-9-]+)\s+app\.?$/i.exec(asked);
		// An apps service the owner added is a connector like any other: its tool is searched for by name, which a search
		// ranks first.
		if (service !== undefined && asking && filing !== null) {
			const name = mcpToolName(service, "ask_for_app_file");
			if (unfound(name)) {
				return search(name);
			}
			calls += 1;
			const call = fauxToolCall(name, { app: filing[2] ?? "", action: filing[1] ?? "" }, { id: `dev-call-${calls}` });
			return fauxAssistantMessage([call], { stopReason: "toolUse" });
		}
		if (service !== undefined && asking && (adding !== null || showing !== null)) {
			const name = mcpToolName(service, adding === null ? "show_app" : "execute");
			if (unfound(name)) {
				return search(name);
			}
			calls += 1;
			const call =
				adding === null
					? fauxToolCall(name, { app: showing?.[1] ?? "", view: "list" }, { id: `dev-call-${calls}` })
					: fauxToolCall(
							name,
							{ app: adding[2] ?? "", code: `app.add_item(item=${JSON.stringify(adding[1] ?? "")})` },
							{ id: `dev-call-${calls}` },
						);
			return fauxAssistantMessage([call], { stopReason: "toolUse" });
		}
		// The dictionary's is searched for with the connector's word and words for the task.
		if (word !== undefined && lookup !== undefined && looking?.[2] === undefined && unfound(lookup)) {
			return search(`${dictionary} look up a word`);
		}
		if (word !== undefined && lookup !== undefined && asking) {
			calls += 1;
			return fauxAssistantMessage([fauxToolCall(lookup, { word }, { id: `dev-call-${calls}` })], {
				stopReason: "toolUse",
			});
		}
		if (last?.role === "toolResult" && last.toolName === NOTE_EDIT_TOOL) {
			return fauxAssistantMessage(
				last.isError ? `That didn't work: ${contentText(last.content)}` : "Saved in your notes.",
			);
		}
		const remember = /^(?:please\s+)?remember\s+(?:that\s+)?(.+?)\.?$/i.exec(question.trim());
		if (remember?.[1] !== undefined) {
			calls += 1;
			return fauxAssistantMessage(
				[
					fauxThinking("Something about a person, which helps in any conversation: it goes in Family."),
					fauxToolCall(NOTE_EDIT_TOOL, { note: "Family", append: `- ${remember[1]}` }, { id: `dev-call-${calls}` }),
				],
				{ stopReason: "toolUse" },
			);
		}
		const listed = /\badd\s+(.+?)\s+to\s+(?:my|our|the)\s+(.+?)\s+list\b/i.exec(question);
		if (listed?.[1] !== undefined && listed[2] !== undefined) {
			const [, text, list] = listed;
			const known = notesIndex(messages).findLast(([name]) => name.toLowerCase().includes(list.toLowerCase()));
			const title = `${list.charAt(0).toUpperCase()}${list.slice(1)} list`;
			const edit: Record<string, string | boolean> =
				known === undefined
					? { note: title, create: true, summary: `What we keep in our ${list} list.`, append: `- [ ] ${text}` }
					: { note: known[0], append: `- [ ] ${text}` };
			calls += 1;
			return fauxAssistantMessage(
				[
					fauxThinking(known === undefined ? `No ${list} list yet: start one.` : `It goes in ${known[0]}.`),
					fauxToolCall(NOTE_EDIT_TOOL, edit, { id: `dev-call-${calls}` }),
				],
				{ stopReason: "toolUse" },
			);
		}
		const shown = /\bshow\s+(?:me\s+)?(?:my|our|the)\s+(.+?)\s+list\b/i.exec(question);
		if (shown?.[1] !== undefined) {
			const list = shown[1].toLowerCase();
			const known = notesIndex(messages).findLast(([name]) => name.toLowerCase().includes(list));
			if (known !== undefined) {
				calls += 1;
				return fauxAssistantMessage(
					[
						fauxThinking(`It is ${known[0]}: show it, for ticking.`),
						fauxToolCall(SHOW_NOTE_TOOL, { note: known[0] }, { id: `dev-call-${calls}` }),
					],
					{ stopReason: "toolUse" },
				);
			}
		}
		if (last?.role === "toolResult") {
			return fauxAssistantMessage(`It is **${contentText(last.content)}** right now.`);
		}
		// Told to fail, it fails before answering, as a model whose request errors does.
		if (/\bfail\b/i.test(question)) {
			return fauxAssistantMessage([], { stopReason: "error", errorMessage: "Dev failure: told to fail." });
		}
		// Answers start with a short thinking block, streamed like a real one, so the page's thinking UI has
		// something to show. Title, recap and tool-label requests above stay plain.
		if (/\b(time|heure|date)\b/i.test(question)) {
			calls += 1;
			return fauxAssistantMessage(
				[
					fauxThinking("The answer depends on the current time, and only the clock tool knows it."),
					fauxText("Let me check the clock."),
					fauxToolCall(CURRENT_TIME_TOOL, {}, { id: `dev-call-${calls}` }),
				],
				{ stopReason: "toolUse" },
			);
		}
		return fauxAssistantMessage([
			fauxThinking(
				[
					`The person wrote: "${question.slice(0, 80)}".`,
					"Nothing to look up, so a short answer with some Markdown to check the rendering.",
				].join("\n"),
			),
			fauxText(
				[
					`You said: _${question.slice(0, 200)}_`,
					"",
					`This is the **development model** ${model.id} talking, so here is some Markdown to check the rendering:`,
					"",
					"- a list item with `inline code`",
					"- a [link](https://example.com)",
					"",
					"```ts",
					'const greeting = "hello from the dev model";',
					"```",
					"",
					'Ask me "what time is it?" to see a tool call.',
				].join("\n"),
			),
		]);
	};
	faux.setResponses([reply]);
	return faux.provider;
}
