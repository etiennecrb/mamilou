// The app put together: every part opened over one database, each given what it needs of the others, and what a person
// sees and does through them (`as`).

import { mkdirSync } from "node:fs";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
	type Conversation,
	type ConversationId,
	Harness,
	type SetTimer,
	type SubmissionId,
} from "@earendil-works/pi-durable";
import type { McpFetch } from "@earendil-works/pi-mcp";
import { config, serviceAccountKeyOf } from "../config.ts";
import type { ApprovalsNeeds } from "../extensions/approvals/approvals-needs.ts";
import type { ApprovalAnswer } from "../extensions/approvals/cards.ts";
import { decisions } from "../extensions/approvals/decisions.ts";
import { allowed } from "../extensions/approvals/gate.ts";
import { screen } from "../extensions/approvals/guard.ts";
import {
	allowTool,
	approvalExtension,
	CLOSED_TOOLS,
	modeIn,
	ownModes,
	takeBack,
} from "../extensions/approvals/modes.ts";
import { calendarExtension } from "../extensions/calendar/calendar.ts";
import { calendarApprovals } from "../extensions/calendar/calendar-changes.ts";
import { googleCalendar } from "../extensions/calendar/google-calendar.ts";
import { type FamilyApps, familyApps } from "../extensions/cliquet-apps/apps.ts";
import { makingApps } from "../extensions/cliquet-apps/apps-making.ts";
import { flatView } from "../extensions/cliquet-apps/apps-model.ts";
import { appsPages } from "../extensions/cliquet-apps/apps-pages.ts";
import { type CliquetSetup, cliquetEmbed } from "../extensions/cliquet-apps/cliquet.ts";
import { type CliquetAccounts, cliquetAccounts } from "../extensions/cliquet-apps/cliquet-accounts.ts";
import { catalog } from "../extensions/connectors/catalog.ts";
import { connectorHost } from "../extensions/connectors/connector-host.ts";
import {
	connectedIn,
	forgetOwnModes,
	forgetPersonalKey,
	personalKeyIn,
	SignInsDoc,
} from "../extensions/connectors/connector-model.ts";
import { connectorPages } from "../extensions/connectors/connector-pages.ts";
import { tidyConnectorSentence } from "../extensions/connectors/connector-sentence.ts";
import { connectors } from "../extensions/connectors/connectors.ts";
import { type SignIns, signIns } from "../extensions/connectors/signin.ts";
import { toolSearchExtension } from "../extensions/connectors/tool-search.ts";
import { type ChatSummary, chatList } from "../extensions/conversations/chat-list.ts";
import { conversationFiles } from "../extensions/conversations/conversation-files.ts";
import { conversations } from "../extensions/conversations/conversations.ts";
import type { ForkMarks } from "../extensions/conversations/fork-model.ts";
import { forkings } from "../extensions/conversations/forks.ts";
import { messenger, type OutgoingMessage } from "../extensions/conversations/messaging.ts";
import { type ModelPicker, modelChoices } from "../extensions/conversations/model-choice.ts";
import { type NewChat, newChats } from "../extensions/conversations/new-chats.ts";
import { threadActions } from "../extensions/conversations/thread-actions.ts";
import { audienceOf, openDatabase, purgeDeleted, Thread, threadOwner } from "../extensions/conversations/threads.ts";
import { type RequestIds, requestIdsOf } from "../extensions/conversations/transcript.ts";
import { uploads } from "../extensions/conversations/uploads.ts";
import { limitAfter } from "../extensions/conversations/withholding.ts";
import { jobClocks } from "../extensions/jobs/clocks.ts";
import { describer } from "../extensions/library/describing.ts";
import { librarian } from "../extensions/library/librarian.ts";
import type { Source } from "../extensions/notes/note-model.ts";
import { notesFor, projectNote, readNotes } from "../extensions/notes/notes.ts";
import { summaryTidier } from "../extensions/notes/project-summary.ts";
import { notifier } from "../extensions/notifications/push.ts";
import { isPicture, People, type PeopleData, profileOf } from "../extensions/people/people.ts";
import { Removals } from "../extensions/people/removals.ts";
import type { Reply } from "../extensions/questions/ask.ts";
import { questionReplies } from "../extensions/questions/replies.ts";
import { routineChanges } from "../extensions/routines/routine-changes.ts";
import { routineClocks } from "../extensions/routines/routine-clock.ts";
import { nextDue, type Rule } from "../extensions/routines/routine-rules.ts";
import { routineRuns } from "../extensions/routines/routine-runs.ts";
import { type Sandbox, sandboxState } from "../extensions/sandbox/sandbox.ts";
import { loadSkills, offeredSkills } from "../extensions/skills/skills.ts";
import { budgetAlerts } from "../extensions/usage/budget-alerts.ts";
import { type ConversationCost, ledger } from "../extensions/usage/usage.ts";
import { startSpend } from "../extensions/usage/usage-model.ts";
import { usagePage } from "../extensions/usage/usage-page.ts";
import { assistantName, t } from "../i18n.ts";
import { publicFetch } from "../shared/address.ts";
import { isSha, openFileStore } from "../shared/file-store.ts";
import { fileType } from "../shared/file-type.ts";
import type { Language } from "../shared/language.ts";
import { type BuiltModels, checkKeys, entryOf, isFaux } from "../shared/models.ts";
import { sealer } from "../shared/seal.ts";
import { type Voices, voices } from "../shared/voice.ts";
import { buildModels } from "./build-models.ts";
import { fauxApps } from "./dev-apps.ts";
import {
	DEV_KEY_ADDRESS,
	DEV_MCP_ADDRESS,
	DEV_SIGN_IN_ADDRESS,
	devKeyFetch,
	devMcpConnection,
	devSignInFetch,
} from "./dev-mcp.ts";
import { appExtensions } from "./extensions.ts";
import { forgetAtStart } from "./forget.ts";
import { handOver } from "./hand-over.ts";
import { emptyTrash, notebook } from "./notebook.ts";
import { detailsOf, openCards } from "./open-cards.ts";
import { type PersonRemovals, removals } from "./removal.ts";
import { conversationTexts, find, type SearchResults, type SearchSources } from "./search.ts";
import { SKILLS_DIR } from "./skills-dir.ts";
import { openSandbox, readyConversations, startClocks, sweepFiles } from "./startup.ts";
import { renameStored } from "./stored-names.ts";
import { subscriptions } from "./subscriptions.ts";
import { toolNamer } from "./tool-labels.ts";
import { usageNeeds } from "./usage-needs.ts";

export const context = BACKGROUND_CONTEXT;

/** How long tidying a connector's sentence may take before the review shows the owner's alone. */
const TIDY_TIMEOUT_MS = 20_000;
/** When the app's own jobs run, in the family's time: at night, when nobody is about. */
const NIGHTLY: Rule = { repeat: "daily", time: "04:00" };

export type Agent = Awaited<ReturnType<typeof openAgent>>;

/** The clock a test runs the app on: the Harness's `now` and `setTimer`, which its clocks sleep on. */
type AgentClock = { now: () => number; setTimer: SetTimer };

/** A change made on a page, by `person`, at `at`. */
function fromPage(person: string, at: number): Source {
	return { by: "page", at, person };
}

/**
 * Open the agent: its database, its connectors and its clocks. `built` is the model of each role, MODELS's unless a
 * test gives its own; a provider a role uses without a key stops the start before anything opens. `voiced` is the
 * dictation and cloud voice endpoints, TRANSCRIPTION's and SPEECH's unless a test gives its own. `cliquet` is the
 * deployment's own Cliquet, which the family's apps come from: CLIQUET_URL's unless the process or a test gives the
 * faux one (`devCliquet` in `dev-apps.ts`); without one there are no family apps. `signInServer` is how requests to
 * the faux authorization server leave, with the faux model: the one of `dev-mcp.ts` unless a test gives one that
 * revokes.
 */
export async function openAgent(
	clock?: AgentClock,
	built: BuiltModels = buildModels(),
	voiced: Voices = { transcription: config.transcription, speech: config.speech },
	cliquet: CliquetSetup | undefined = config.cliquet,
	signInServer?: McpFetch,
) {
	const { models, roles } = built;
	await checkKeys(built);
	// The one-shot requests, titles, tool labels, recaps, descriptions and tidied sentences, ask the light model. They
	// and the guard's think as little as the model allows (`complete.ts`): an entry's thinking is its conversations'.
	const light = roles.light.model;
	// With the faux model as the default, the faux addresses reach the faux servers (`dev-mcp.ts`), never the network:
	// beside a real default, a faux entry leaves its conversations' connectors and sign-ins to the real addresses.
	const faux = isFaux(roles.default.model);
	const now = clock?.now ?? Date.now;
	mkdirSync(config.dataDir, { recursive: true });
	const store = openFileStore(config.filesDir);

	// First of all: the purge finds the deleted conversations by a stored name, and would find none under an older one.
	await renameStored(config.databasePath);
	// Deleted threads are erased now, before the Harness opens and caches anything (see threads.ts).
	const purged = await purgeDeleted(config.databasePath);
	if (purged.length > 0) {
		console.log(`erased ${purged.length} deleted conversation(s): ${purged.join(", ")}`);
	}

	const computer = config.sandbox !== undefined;
	// Read once: a skill added or changed takes effect at the next start. One that needs the computer is offered only
	// with a sandbox, which gets every skill's files (`skills.ts`).
	const skills = await loadSkills(SKILLS_DIR);
	const offered = offeredSkills(skills, computer);
	const nightly = (after: number) => nextDue(NIGHTLY, after, config.timeZone);
	// The clocks of the app's own jobs: background tasks of a conversation of its own (`clocks.ts`).
	const jobs = jobClocks({
		jobs: [
			{ name: "trash", next: nightly, run: emptyTrash },
			// The family's apps, each person's whose list is kept, and the service's tools, are read again at night, after
			// the commit that arms the next sleep: a read reaches the apps service. Who may build is told again where
			// Cliquet may not have it. And the removals interrupted are finished, for the same reason and with the accounts
			// left to delete.
			{
				name: "apps",
				next: nightly,
				run: async () => {
					setImmediate(() => {
						void appsAgain();
						void host.relist();
						void apps.refreshPeople();
						removing.finishInterrupted().catch((error) => {
							if (!closing.signal.aborted) {
								console.error("finishing the removals interrupted failed", error);
							}
						});
					});
				},
			},
		],
		claim: async (tx, id) => {
			(await tx.doc(Thread, id)).visibility = "app";
		},
	});
	// The clocks of the routines, in the same conversation (`routine-clock.ts`). What a run does (`runs`) is made once the
	// Harness is open, before a clock can wake.
	const Clock = routineClocks({
		timeZone: config.timeZone,
		now,
		home: jobs.home,
		conversationFor: (tx, routine, by) => runs.conversationFor(tx, routine, by),
		run: (input, runContext) => runs.run(input, runContext),
		settle: (tx, input, outcome) => runs.settle(tx, input, outcome),
		notify: (input, outcome) => runs.notify(input, outcome),
	});
	// What the ledger and its limits ask of the rest (`usage-needs.ts`), some of it open only after the Harness is.
	const forUsage = usageNeeds({
		owner: config.ownerEmail,
		timeZone: config.timeZone,
		later: { harness: () => harness, notifications: () => notifications },
	});
	// What a conversation can do besides its connectors (`extensions.ts`).
	const { registry, head, tail, extras, library } = appExtensions({
		settings: config,
		store,
		now,
		computer,
		familyApps: cliquet !== undefined,
		skills: offered,
		routineTasks: Clock.tasks,
		usage: forUsage,
		later: {
			connectors: () => host.any(),
			appsInstalled: () => host.appsService() !== undefined,
			waitsOnAnswer: (id) => waitsOnAnswer(id),
			brings: (skill, api) => brings(skill, api),
			search: () => ({ harness, lastMessageOf, timeZone: config.timeZone }),
		},
	});

	// The interface's names for the tools it has no copy for, asked for each time a server connects (`tool-labels.ts`).
	const naming = toolNamer({ models, model: light, charge: () => costs.charge("labels") });

	// The connectors as the catalog says: the built-in MCP servers, connected with the typed key or the deployment's,
	// the family calendar, the servers the owner added, and each tool as its mode says (`modes.ts`), a call on Ask
	// waiting on a card until someone allows it, one on auto mode judged by the guard (`guard.ts`) first. The catalog is
	// applied once the Harness is open, and again at each change on the owner's page (`connector-host.ts`). The guard
	// reads the Harness, which exists by the time a tool runs.
	const seal = config.connectorKey === undefined ? undefined : sealer(config.connectorKey);
	// Made once the Harness is open, before anything signs in.
	let signing: SignIns;
	// Made once the Harness is open, before the catalog is first applied.
	let apps: FamilyApps;
	// Made once the Harness is open, before the family's apps exist.
	let accounts: CliquetAccounts | undefined;
	// Made once the Harness is open, before a clock can wake.
	let removing: PersonRemovals;
	/**
	 * What Cliquet may not have taken yet is sent again, then the family's list is read: in that order, since the list
	 * read before the apps of a person removed move to the family's account would have them where they were. Neither
	 * throws.
	 */
	async function appsAgain(): Promise<void> {
		await accounts?.retell();
		await apps.refresh();
	}
	/** Nobody signs in for another person: a shared conversation's calls carry no one's sign-in, key or modes. */
	async function actingPerson(id: ConversationId): Promise<string | undefined> {
		const audience = audienceOf(await threadOf(id));
		return "person" in audience ? audience.person : undefined;
	}
	// How the tools that change something ask the person first, by the tool's name: what each extension says of its own.
	const calendar = { client: () => host.calendar(), timeZone: config.timeZone };
	const rules: ApprovalsNeeds["rules"] = { ...calendarApprovals(calendar) };
	const host = connectorHost({
		registry,
		head,
		tail,
		extras,
		approvals: (tools, catalog) =>
			approvalExtension({
				tools,
				catalog,
				rules,
				asksWhen: (name) => apps?.asksWhen(name),
				personOf: actingPerson,
				judge: (call, callContext) =>
					screen(
						{ harness, models, model: roles.guard.model, closing: closing.signal, charge: costs.charge },
						call,
						callContext,
					),
				asked: (call) => approving.asked(call),
			}),
		...(seal === undefined ? {} : { sealer: seal }),
		// With the faux model, the faux addresses reach the faux MCP servers (`dev-mcp.ts`), never the network: the ones
		// that take each person's sign-in or key through a `fetch` of their own, which hears the headers.
		...(faux
			? {
					connectionFor: (address: string) =>
						address === DEV_MCP_ADDRESS ? async () => devMcpConnection() : fauxApps.connectionFor(address),
					fetchFor: (address: string) =>
						address === DEV_KEY_ADDRESS || address === DEV_SIGN_IN_ADDRESS ? devKeyFetch() : undefined,
				}
			: {}),
		// The family calendar needs a service account's key, and is reached without MCP (`google-calendar.ts`).
		calendar: (key) => {
			const client = googleCalendar({ key, calendarId: key.calendarId, timeZone: config.timeZone });
			return { client, extension: calendarExtension({ ...calendar, allowed }) };
		},
		labels: naming.labels,
		name: naming.name,
		// The deployment's own Cliquet, as the account the family's apps act as (`cliquet-accounts.ts`), made once the
		// Harness is open.
		...(cliquet === undefined
			? {}
			: {
					familyApps: {
						connection: (caller) => {
							if (accounts === undefined) {
								throw new Error("the family's apps service was reached before the Harness opened");
							}
							return accounts.connection(caller);
						},
						callerOf: (id, tool, args) => apps.callerOf(id, tool, args),
						...(cliquet.connect === undefined ? {} : { connect: cliquet.connect }),
						// Listed at last after the start could not: the family's apps, and who may build, which failed then.
						listed: () => void appsAgain(),
						...(cliquet.retryMs === undefined ? {} : { retryMs: cliquet.retryMs }),
					},
				}),
		// The family's apps exist once the Harness is open, before the catalog is first applied.
		appsHooks: () => apps.hooks(),
		signIns: () => signing,
		personalKeyOf: async (person, connector) =>
			personalKeyIn(await harness.snapshot(SignInsDoc, context), person, connector),
		forgetPersonalKey: (person, connector, sealed) =>
			harness.commit((tx) => forgetPersonalKey(tx, person, connector, sealed), context),
		isConnected: async (person, connector) =>
			connectedIn(await harness.snapshot(SignInsDoc, context), person, connector),
		personOf: actingPerson,
	});

	// The search of the added connectors' tools, which are in no request until found (`tool-search.ts`). Outside the
	// default list: a conversation adds it while it has such a connector on (`connectors.ts`).
	registry.install(toolSearchExtension(() => host.state()));
	// The app's own jobs: no conversation selects them, and Pi Durable runs a task without that.
	registry.install(jobs.extension);

	// Set right after the Harness opens, before `resume()` can run a tool call; it needs the database's owner ID.
	let sandbox: Sandbox | undefined;
	// Kept for the reads Pi Durable has no other way to, such as a conversation's submissions (`requestIdsOf`). With
	// `secure_delete` on, what Pi Durable drops is overwritten in the file (`openDatabase`).
	const { storage } = await openDatabase(config.databasePath);
	const harness = await Harness.open(
		storage,
		{
			models,
			registry,
			settings: {
				// Read at every use: the connectors installed while the app runs join it (`connector-host.ts`).
				get extensions() {
					return host.defaults();
				},
			},
			// Asked for at every model turn and before every tool call; building it calls nothing, and only the coding
			// tools' operations reach the sandbox (`sandbox.ts`). `undefined` without a sandbox.
			env: (target) => sandbox?.env(target),
			// The kind says what happened: a faulted task, or one cut off by crashes `restartLimit` (5) times in a row,
			// which then ends rather than taking the app down at every start.
			onReport: (report) => console.error(`[pi-durable] ${report.kind}`, report.error),
			// A test's clock; the clocks' sleeps are stored on it.
			...(clock === undefined ? {} : { now: clock.now, setTimer: clock.setTimer }),
			// Every conversation counts its spend from the commit that makes it (`usage-model.ts`).
			conversationCreated: (tx, conversation) => startSpend(tx, conversation.id),
		},
		context,
	);
	// What commits store, for the pages and the times each conversation was last written in (`subscriptions.ts`).
	const watched = subscriptions(harness, host);
	// Whose each conversation is, who reads it, what it is called and when it was last written in (`conversations.ts`).
	const reads = conversations({ harness, now, onCommit: watched.onCommit });
	const { allConversations, threadOf, ownThread, readThread, readableConversation } = reads;
	const { titleOf, lastMessageOf } = reads;
	/** Tells `person`, who answered a card of `conversation`, how its turn ends. */
	const answered = (conversation: Conversation, person: string) => {
		watchAnswered(conversation, person).catch((error) =>
			console.error(`watching the turn of conversation ${conversation.id} for who answered failed`, error),
		);
	};
	// What a person answers on the cards a turn waits on, to allow a call (`decisions.ts`) and to a question
	// (`replies.ts`): made before a resumed run can ask, and before the messenger, which they tell and which closes them.
	const approving = decisions({
		harness,
		now,
		rules,
		withheld: (conversation, person, call) => withheld(conversation, person, `approval:${call}`),
		allowTool: (tx, id, tool, person) => allowTool(tx, id, tool, { by: person, at: now() }),
		answered,
	});
	const replies = questionReplies({
		harness,
		now,
		withheld: (conversation, person, call) => withheld(conversation, person, `answer:${call}`),
		framed: (conversation, person, text) => framedAnswer(conversation, person, text),
		answered,
	});
	// The cards the turns under way wait on (`open-cards.ts`).
	const cards = openCards(harness, watched.onCommit, [approving, replies]);
	/** The first question conversation `id`'s turn waits on, when it asked one. */
	const questionWaiting = async (id: ConversationId) => (await replies.waiting(id))[0]?.question;
	// What every model request costs, watched from now on, before any run resumes (`usage.ts`).
	const costs = ledger({
		...forUsage,
		harness,
		storage,
		context,
		now,
	});
	// The entry of MODELS each conversation answers with, `default` unless someone picked another (`model-choice.ts`).
	const choices = modelChoices({ harness, context, built });
	// The erased conversations' users and directories leave the sandbox too. Recorded now, before the root opens, because
	// the root's ID comes back when every conversation was erased (see sandbox.ts).
	const { owner, forget } = await sandboxState(harness, purged, context);
	// For the same reason, nothing stored names them any more, in an older revision either (`forgetAtStart`).
	if (purged.length > 0) {
		await forgetAtStart(harness, storage, purged, context);
	}
	await handOver(harness, config.ownerEmail, now());
	// Notifications to people's devices, which their pages showing a conversation hold back (`push.ts`).
	const notifications = await notifier(harness, { contact: config.ownerEmail, now, assistantName }, context);
	const { readers } = notifications;
	// The owner's alerts at 80% and 100% of the month's budget (`budget-alerts.ts`).
	const alerts = budgetAlerts({ ...forUsage, costs });
	/** Aborted when the app closes, so a title, recap or description request in flight does not outlive it. */
	const closing = new AbortController();
	// The connectors' switches: a person's choices and a conversation's own, which its agent follows from its next
	// message (`connectors.ts`).
	const keeper = connectors({
		harness,
		context,
		byName: (name) => registry.snapshot().extension(name),
		defaults: () => new Set(host.defaults().map((extension) => extension.name)),
		catalog: () => host.state(),
		mode: (name) => modeIn(host.state(), name),
		audienceOf: async (id, reader) => {
			const thread = reader === undefined ? await threadOf(id) : await readThread(id, reader);
			return { owner: threadOwner(thread), shared: !("person" in audienceOf(thread)) };
		},
		isShared: async (tx, id) => !("person" in audienceOf(await tx.doc(Thread, id))),
	});
	// The forks of conversations: branches, and the versions of a thread (`forks.ts`).
	const forks = forkings({
		harness,
		context,
		now,
		configureModel: choices.forkIn,
		threadOf,
		rests: cards.rests,
		waitingCalls: async (id) => detailsOf(await cards.asked(id)),
		records: allConversations,
		lastMessageOf,
		inherit: keeper.inherit,
	});
	// The accounts in the deployment's own Cliquet (`cliquet-accounts.ts`), each made at its first need.
	if (cliquet !== undefined) {
		accounts = cliquetAccounts({
			harness,
			context,
			url: cliquet.url,
			embed: cliquetEmbed({
				url: cliquet.url,
				token: cliquet.embedToken,
				...(cliquet.fetch === undefined ? {} : { fetch: cliquet.fetch }),
			}),
			...(seal === undefined ? {} : { sealer: seal }),
		});
	}
	// The family's apps, in the family's apps service (`apps.ts`): their list, kept for the prompt and the Apps page,
	// and whom each call acts as.
	apps = familyApps({
		harness,
		context,
		service: () => host.appsService(),
		conversations: reads,
		...(accounts === undefined ? {} : { accounts }),
		now,
		follow: () => host.relist(),
		store,
	});
	// What a conversation that makes one is given (`apps-making.ts`).
	const brings = makingApps({ conversations: reads, host, select: keeper.select, mayBuild: apps.mayBuild });
	// The sign-ins of the connectors each person signs in to (`signin.ts`). With the faux model, the faux server's
	// sign-in goes to the faux authorization server (`dev-mcp.ts`), never the network.
	const devSignIn = faux && config.appUrl !== undefined ? (signInServer ?? devSignInFetch(config.appUrl)) : undefined;
	signing = signIns({
		harness,
		context,
		...(seal === undefined ? {} : { sealer: seal }),
		...(config.appUrl === undefined ? {} : { appUrl: config.appUrl }),
		now,
		fetchFor: (address) => (devSignIn !== undefined && address === DEV_SIGN_IN_ADDRESS ? devSignIn : publicFetch),
	});
	// The owner's catalog of connectors (`catalog.ts`), applied by the host now, before a resumed run can call a tool,
	// and again at each change.
	const owned = catalog({
		harness,
		context,
		...(seal === undefined ? {} : { sealer: seal }),
		now,
		read: (address, headers, id) => host.read(address, headers, id),
		tidy: (label, sentence) =>
			tidyConnectorSentence(
				models,
				light,
				{ label, sentence },
				AbortSignal.any([closing.signal, AbortSignal.timeout(TIDY_TIMEOUT_MS)]),
				costs.charge("connector"),
			),
		validKey: (id, value) => id !== "calendar" || serviceAccountKeyOf(value) !== undefined,
		signIn: () => signing.problem(),
		changed: () => host.refresh(harness, context),
		// Everyone's sign-in or key to a connector removed goes with it, and the modes each person set on its tools.
		forgetSignIns: async (tx, id) => {
			await signing.forget(tx, id);
			await forgetOwnModes(tx, id);
		},
	});
	await host.refresh(harness, context);
	// The family's apps service, listed before a resumed run can call its tools, as the other built-in servers are, and
	// the family's apps as it lists them now, and who may build where Cliquet may not have it, not awaited.
	if (cliquet !== undefined) {
		await host.relist();
		void appsAgain();
	}

	// What a person's page and the owner's do with the connectors (`connector-pages.ts`).
	const connectorsPages = connectorPages({
		catalog: owned,
		connectors: keeper,
		ownModes: ownModes({ harness, context }),
		signIns: signing,
		host,
		alwaysAsks: (tool) => Object.hasOwn(rules, tool) || CLOSED_TOOLS.has(tool),
	});

	// The files sent ahead of their message (`uploads.ts`).
	const { describeUpload, refusalOf, upload } = uploads({
		store,
		computer,
		modelOf: (entry) => entryOf(built, entry).model,
	});
	// What a person's messages and decisions become, and the watch on each answer (`messaging.ts`).
	const {
		sendMessage,
		sendDecision,
		withheld,
		keptFromModel,
		limitOn,
		framedAnswer,
		steer,
		waitsOnAnswer,
		watchAnswered,
		watchResumed,
		explainUnanswered,
		recapTurn,
	} = messenger({
		harness,
		store,
		now,
		timeZone: config.timeZone,
		computer,
		models,
		model: light,
		charge: costs.charge,
		limits: { refusalIn: costs.refusalIn, recorded: costs.flush },
		owner: config.ownerEmail,
		leaving: async (person) => (await harness.snapshot(Removals, context))?.people[person] !== undefined,
		closing: closing.signal,
		notifications,
		cards,
		questionWaiting,
		conversations: {
			threadOf,
			titleOf,
			describeUpload,
			refusalOf: async (file, id) => refusalOf(file, (await choices.next(id)).model),
			beforeMessage: keeper.sync,
			switchModel: choices.switchIn,
			openCards: cards.closing,
			cardsClosed: cards.wake,
		},
	});
	// Dictation and the cloud voice (`voice.ts`): judged and charged as a message in the conversation they are asked
	// from would be, when the person reads it, else against this month's caps alone.
	const voicesOf = voices({
		voices: voiced,
		owner: config.ownerEmail,
		conversation: readableConversation,
		refusal: (person, conversation) =>
			conversation === undefined ? costs.capFor(person) : limitOn(conversation, () => person),
		charge: costs.chargeService,
	});
	// What a person does with the libraries, and the files they allow a conversation (`librarian.ts`).
	const libraries = librarian({
		harness,
		store,
		extensions: { library },
		select: keeper.select,
		conversations: { threadOf, readThread, describeUpload, sendDecision, withheld },
	});
	// A new chat's conversation, opened with its first message (`new-chats.ts`).
	const { start } = newChats({
		harness,
		threadOf,
		models: choices,
		connectors: keeper,
		setAccess: libraries.setAccess,
		sendMessage,
	});
	// The routines' runs, which the clocks reach (`routine-runs.ts`): made before `startClocks` and `resume()` can
	// wake one.
	const runs = routineRuns({
		harness,
		now,
		timeZone: config.timeZone,
		models: choices,
		connectors: keeper,
		notifications,
		conversations: {
			threadOf,
			peopleNow,
			limitAfter,
			untilRest: cards.untilRest,
			explainUnanswered,
			recapTurn,
			waitsOnAnswer,
			questionWaiting,
			keptFromModel,
		},
	});
	// The decision on a routine's card, and what a person changes on the Scheduled page (`routine-changes.ts`).
	const routines = routineChanges({
		harness,
		clock: Clock,
		now,
		timeZone: config.timeZone,
		models: choices,
		conversations: { threadOf, waitsOnAnswer, sendDecision, withheld },
	});

	/** Those the owner's page lists whatever they did: the owner and, with FAMILY, those it names. */
	const knownPeople = [config.ownerEmail, ...(config.signIn.mode === "header" ? config.signIn.family : [])];

	// Removing a person who left the family, at once and in what follows, a night's round included (`removal.ts`).
	removing = removals({
		harness,
		context,
		now,
		...(clock === undefined ? {} : { setTimer: clock.setTimer }),
		closing: closing.signal,
		owner: config.ownerEmail,
		known: knownPeople,
		conversations: reads,
		peopleNow,
		costs,
		apps,
		cliquet: cliquet !== undefined,
		routines,
		host,
		signIns: signing,
	});

	if (config.sandbox !== undefined) {
		sandbox = openSandbox({ harness, settings: config.sandbox, owner, forget, skills });
	}

	// The root conversation is created on the first run and is the first chat in the sidebar. It is not recreated once
	// other conversations exist: a deleted root stays deleted.
	const any = await harness.commit((tx) => tx.scanConversations({}, 1), context);
	if (any.items.length === 0) {
		await harness.root(context, { agent: choices.agentFor() });
	}
	// After the root, which a first run makes before any other conversation: then the app's own, and the clocks.
	await startClocks(harness, jobs, Clock);

	// Every conversation set right before its run goes on, then the stored files nothing lists removed (`startup.ts`).
	const listed = await readyConversations({
		harness,
		conversations: reads,
		models: choices,
		connectors: keeper,
		costs,
	});
	// The budget alerts a stopped process reached without pushing them.
	await alerts.catchUp();
	await sweepFiles({ harness, store, listed, renderers: await apps.renderers() });

	// Continue any run a previous process (a restart, a crash) left unfinished, the cards it showed already known.
	await cards.resume((await harness.inspect(context)).submissions.map((submission) => submission.conversationId));
	harness.resume();

	/** What each conversation says, read once for the search (`search.ts`). */
	const conversationText = conversationTexts(harness);

	// What a person does with the family's apps, on their page and through their screens (`apps-pages.ts`).
	const appsOf = appsPages({ harness, apps, accounts, host, readThread, sendDecision, withheld });
	// What a person does to a thread (`thread-actions.ts`).
	const actionsOf = threadActions({
		harness,
		conversations: reads,
		forks,
		owner: config.ownerEmail,
		limitOn,
		sendMessage,
	});
	// The files each conversation lists, for the people who read it (`conversation-files.ts`).
	const filesOf = conversationFiles({ harness, store, threadOf });
	// The sidebar's list, as each person sees it (`chat-list.ts`).
	const chats = chatList({ harness, conversations: reads, rests: cards.rests, waitsOnAnswer });
	// Library files described in the background (`describing.ts`). Its notes each have a library.
	const descriptions = describer({
		harness,
		store,
		models,
		model: light,
		reading: () => sandbox?.worker(),
		libraries: async () => (await readNotes(harness, BACKGROUND_CONTEXT)).notes.map((note) => note.id),
		signal: closing.signal,
		charge: costs.charge("description"),
	});
	// What a person does with notes and projects on the pages (`notebook.ts`).
	const notebooks = notebook({
		harness,
		computer,
		ownThread,
		readThread,
		tidyProject: summaryTidier({
			harness,
			models,
			model: light,
			signal: closing.signal,
			charge: costs.charge("summary"),
		}),
	});

	// The usage page: what the family's usage costs and its limits (`usage-page.ts`), and who may build apps
	// (`cliquet-accounts.ts`).
	const usage = {
		...usagePage({ ...forUsage, costs, known: knownPeople }),
		/** Whether person `email` may build apps: everyone by default. */
		mayBuild: async (email: string): Promise<boolean> => (await accounts?.mayBuild(email)) ?? false,
		/**
		 * Let person `email` build apps or not; rejects when Cliquet could not be told, the choice kept, which the
		 * builder's tools follow at once.
		 */
		setMayBuild: async (email: string, allowed: boolean): Promise<void> => accounts?.setMayBuild(email, allowed),
	};

	/** The people's names, by address. */
	async function peopleNow(): Promise<PeopleData> {
		return (await harness.snapshot(People, context)) ?? People.definition.initial();
	}

	/**
	 * What `person`, by their address, sees and does: their conversations and those shared with the family, their notes
	 * and the family's, the libraries of those. Every route of a request goes through the agent of its person, so another
	 * person's conversation or note is one that does not exist (`undefined`, or an error saying there is none).
	 */
	function as(person: string) {
		const audience = { person } as const;
		const visibleNotes = async () => notesFor(await readNotes(harness, context), audience);
		const by = () => fromPage(person, now());
		const list = async (language: Language, showing?: ConversationId): Promise<ChatSummary[]> =>
			chats.list(person, await visibleNotes(), language, showing);
		const theirNotes = notebooks.of(person, visibleNotes, by);
		return {
			/** Their address. */
			person,
			/** What they are called, and the names of everyone the page may name. */
			people: peopleNow,
			/** Their name and picture (`people.ts`). */
			...profileOf(harness, store, person),
			/** Their devices that take notifications (`push.ts`). */
			push: notifications.of(person),
			/**
			 * Their page `page` shows conversation `id`, or no longer does: while it does, its answers notify them of
			 * nothing.
			 */
			reading(id: ConversationId, page: string, shown: boolean): void {
				readers.see(person, page, id, shown);
			},
			/**
			 * Every conversation someone has written in that they read, a row for each thread (`chat-list.ts`): the version
			 * `showing` names, when it is one of the thread's, else the latest.
			 */
			list,
			/** Whose conversation `id` is, by their address, without listing them all; NotYours for one they do not read. */
			async owner(id: ConversationId): Promise<string> {
				return threadOwner(await readThread(id, person));
			},
			/** The conversation, unless it is unknown, deleted, or someone else's they did not share. */
			get: (id: ConversationId): Promise<Conversation | undefined> => readableConversation(id, person),
			/** Dictation and read aloud's cloud voice, each `undefined` while its setting is not (`voice.ts`). */
			...voicesOf(person),
			/** What they do to a thread: fork it, star, archive, name, share or delete it (`thread-actions.ts`). */
			...actionsOf(person),
			/** The request IDs of conversation `id`'s latest messages, for its page (`requestIdsOf`). */
			async requestIds(id: ConversationId): Promise<RequestIds> {
				await readThread(id, person);
				return requestIdsOf(storage, id);
			},
			/** What they may fork in conversation `id`, for its page. */
			async forkMarks(id: ConversationId): Promise<ForkMarks> {
				await readThread(id, person);
				return forks.marks(id, person);
			},
			/**
			 * The notes they see, for the Notes page: their own and the family's, and the projects (`notebook.ts`). Their
			 * changes are made like the model's (`editNotes`), and each throws a NoteError, with the reason to show, when it
			 * cannot be made; another person's note is one there is none of.
			 */
			notes: theirNotes.notes,
			projects: theirNotes.projects,
			/** Their routines and the family's (`routine-changes.ts`). */
			routines: routines.of(person, visibleNotes),
			/** The libraries they read (`librarian.ts`). */
			library: libraries.of(person, visibleNotes, by),
			/**
			 * What the global search finds of what they read (`search.ts`): their conversations, archived ones too, the
			 * notes, routines, libraries and apps they reach, and the page's actions.
			 */
			async search(query: string, language: Language): Promise<SearchResults> {
				const notes = await visibleNotes();
				const library = libraries.of(person, visibleNotes, by);
				const libraryNotes = notes.notes.filter(
					(note) => note.special === "family" || projectNote(notes, note.id) !== undefined,
				);
				const sources: SearchSources = {
					conversations: await list(language),
					notes,
					routines: await routines.of(person, visibleNotes).list(),
					libraries: computer
						? await Promise.all(
								libraryNotes.map(async (note) => ({
									note: note.id,
									owner: note.special === "family" ? t(language, "noteFamily") : note.title,
									data: await library.read(note.id),
								})),
							)
						: undefined,
					// The apps they see, never another person's own.
					apps: host.appsOn() ? flatView(await apps.view(person)) : undefined,
					documents: computer,
					textOf: conversationText,
				};
				return find(sources, query, language);
			},
			/** Their connectors in Settings, and their own connections to the ones each person's (`connector-pages.ts`). */
			connectors: connectorsPages.of(person),
			/**
			 * The entries of MODELS the composer offers, and the one each conversation they write in answers with
			 * (`model-choice.ts`). A name that is no entry is refused with UnknownEntry.
			 */
			model: {
				/** The menu of a new chat's composer, which starts on `default`. */
				draft: (): Promise<ModelPicker> => choices.picker(),
				/** The menu of conversation `id`'s composer; NotYours for one they do not read. */
				async of(id: ConversationId): Promise<ModelPicker> {
					await readThread(id, person);
					return choices.picker(id);
				},
				/**
				 * Pick entry `name` for conversation `id`, which they write in, from its next message; NotYours for one they
				 * do not read.
				 */
				async choose(id: ConversationId, name: string): Promise<void> {
					await readThread(id, person);
					await choices.choose(id, name, person);
				},
			},
			/** The family's apps they see, their screens and what they do with them (`apps-pages.ts`). */
			apps: appsOf(person),
			/** The connectors' catalog, for the owner alone (`catalog.ts`): `undefined` for anyone else. */
			catalog: person === config.ownerEmail ? connectorsPages.owners(person) : undefined,
			/** What they spent this month, in dollars, at the catalog's prices and the voices' settings' (`usage.ts`). */
			spend: (): Promise<number> => costs.spentBy(person),
			/**
			 * What conversation `id` cost so far, its branches' and versions' source included, with the line above its
			 * composer and its ceiling; NotYours for one they do not read.
			 */
			async conversationSpend(id: ConversationId): Promise<ConversationCost> {
				await readThread(id, person);
				return costs.conversation(id);
			},
			/** The usage page, for the owner alone (`usage-page.ts`): `undefined` for anyone else. */
			usage: person === config.ownerEmail ? usage : undefined,
			/** Removing a person who left the family, for the administrator alone (`removal.ts`): `undefined` for others. */
			removal: person === config.ownerEmail ? removing.page : undefined,
			/**
			 * Their new chat's first message: opens its conversation, theirs, and submits it, and resolves with the
			 * conversation id. Refused with UnknownEntry when the entry of MODELS it names (`options.model`) is none.
			 */
			start: (message: OutgoingMessage, requestId: string, language: Language, options: NewChat = {}) =>
				start(message, requestId, language, options, person),
			grant: (conversation: Conversation, call: string, paths: readonly string[], allow: boolean, language: Language) =>
				libraries.grant(conversation, call, paths, allow, language, person),
			/**
			 * Answer the card of a call of `tools`, or of one of them, that waits in a conversation they write in: allow it once, with
			 * what they picked on the card (`choice`), allow the tool for the rest of the conversation, or refuse.
			 */
			approve: (
				conversation: Conversation,
				call: string,
				tools: string | ReadonlySet<string>,
				answer: ApprovalAnswer,
				choice?: JsonValue,
			) => approving.decide(conversation, call, tools, answer, choice, person),
			/** What the calls that asked in conversation `id`, which they read, keep of their cards (`withAsked`). */
			async asked(id: ConversationId) {
				await readThread(id, person);
				return cards.asked(id);
			},
			/** Take back a tool allowed for the rest of conversation `id`, which they read: its next call asks again. */
			async revoke(id: ConversationId, tool: string): Promise<void> {
				await readThread(id, person);
				await harness.commit((tx) => takeBack(tx, id, tool), context);
			},
			/**
			 * Decide on a proposed routine's card: a new one for them or the family, on the entry of MODELS the card
			 * posted, `null` to follow `default`, the conversation's without one (UnknownEntry for a name that is none).
			 */
			decideRoutine: (
				conversation: Conversation,
				call: string,
				approved: boolean,
				family: boolean | undefined,
				language: Language,
				entry?: string | null,
			) => routines.decide(conversation, call, approved, family, language, person, entry),
			/** What the chips of an answer do with the note it changed (`notebook.ts`). */
			...theirNotes.chips,
			/**
			 * The files of a conversation they read, one at a time, and deleting one of its own (`conversation-files.ts`).
			 */
			...filesOf(person),
			send: (conversation: Conversation, message: OutgoingMessage, requestId: string, language: Language) =>
				sendMessage(conversation, message, requestId, language, person),
			/** Answer the card of a question that waits, in a conversation they write in. */
			answer: (conversation: Conversation, call: string, reply: Reply) =>
				replies.answer(conversation, call, reply, person),
			steer: (conversation: Conversation, id: SubmissionId, language: Language) =>
				steer(conversation, id, language, person),
		};
	}

	await removing.finishInterrupted();

	// Last, once everything the watches reach is set up.
	void watchResumed().catch((error) => console.error("watching the answers a restart left failed", error));

	return {
		/**
		 * Settles when the Harness closes: `failed` when a storage error closed it for good, after which every request
		 * would fail. What to do about that (exit) is the process's decision, not the agent's.
		 */
		closed: harness.closed,
		/** What the startup log says about each connected MCP server. */
		mcpServers: host.servers().map((server) => server.label),
		/** The skills conversations are offered, by name. */
		skills: offered.map((skill) => skill.name),
		/** Whether there is a sandbox: the libraries exist only with one. */
		computer,
		/** Whether the deployment has a Cliquet of its own: the Apps page and the screens exist only then. */
		appsOn: () => host.appsOn(),
		/** Whether `sha` is a screens' page kept from the family's apps service, which the screens' route serves. */
		isRenderer: (sha: string) => apps.isRenderer(sha),
		/** Whether the family calendar is connected. */
		calendar: host.calendar() !== undefined,
		/** The interface's names for the tools `i18n.ts` does not name; filled in by the startup request, if any. */
		toolLabels: naming.labels,
		/** What a person sees and does, by their address: every request's own agent. */
		as,
		upload,
		/** Where a stored file's bytes are, to stream them. */
		filePath: (sha: string) => store.path(sha),
		/**
		 * Profile picture `sha`, to serve it to anyone in the family, as their names are; `undefined` when it is nobody's
		 * picture, so no other stored file is reached this way.
		 */
		async picture(sha: string): Promise<{ sha: string; size: number; type: string; name: string } | undefined> {
			if (!isSha(sha) || !isPicture(await harness.snapshot(People, context), sha)) {
				return undefined;
			}
			const size = await store.size(sha);
			return size === undefined ? undefined : { sha, size, type: fileType(await store.head(sha), ""), name: "picture" };
		},
		/** What an open page watches (`subscriptions.ts`). */
		...watched.pages,
		/**
		 * Call `listener` when a recorded request takes the month's total to 80% or 100% of the owner's budget, once each
		 * per month, after the commit that marks it. It must return at once. Returns how to stop.
		 */
		onBudgetAlert: costs.onBudgetAlert,
		/** Settles once every model request answered so far is in the family's usage. */
		usageRecorded: costs.flush,
		/** Settles once no person's removal goes on in the background. */
		removalsOver: removing.over,
		async close() {
			closing.abort();
			naming.close();
			descriptions.close();
			// The MCP servers first: a call in flight then ends as a failed tool result, where closing the Harness first
			// would wait for it, since an MCP call does not stop on abort (`mcp.ts`), up to its timeout.
			await host.close();
			await removing.over();
			await costs.close();
			await alerts.settled();
			await harness.close(context);
			sandbox?.close();
		},
	};
}
