// The ledger and its limits on Pi Durable alone, without the app: what an answer costs is charged to who asked for it,
// the owner hears of the budget, a run stops at its conversation's ceiling, and a cap refuses the next input.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createAssistantMessageEventStream, type Provider } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { obj } from "@earendil-works/pi-schema";
import { budgetAlerts } from "../src/extensions/usage/budget-alerts.ts";
import { limitsExtension } from "../src/extensions/usage/caps.ts";
import { ledger } from "../src/extensions/usage/usage.ts";
import { startSpend } from "../src/extensions/usage/usage-model.ts";
import type { OwnerNotice, UsageNeeds } from "../src/extensions/usage/usage-needs.ts";

const OWNER = "me@localhost";
const LEA = "lea@localhost";

/** `provider`, each of whose answers costs a dollar. */
function dollarEach(provider: Provider): Provider {
	return {
		...provider,
		streamSimple: (model, transcript, options) => {
			const priced = createAssistantMessageEventStream();
			void (async () => {
				for await (const event of provider.streamSimple(model, transcript, options)) {
					if (event.type === "done") {
						event.message.usage.cost.total = 1;
					}
					priced.push(event);
				}
				priced.end();
			})();
			return priced;
		},
	};
}

test("an answer is charged to who asked, the owner hears of the budget, and the limits stop what comes next", async () => {
	const notices: OwnerNotice[] = [];
	const stopped: boolean[] = [];
	const needs: UsageNeeds = {
		owner: OWNER,
		timeZone: "Europe/Paris",
		people: async () => ({ named: [LEA], nameOf: (person) => (person === LEA ? "Léa" : "Me") }),
		namedIn: async () => [LEA],
		notifyOwner: async (notice) => {
			notices.push(notice("fr"));
			return true;
		},
		// Every message here is Léa's.
		startedBy: () => ({ person: LEA }),
		ownerOf: async () => OWNER,
		ownerNow: async () => OWNER,
		endsRun: () => false,
		withdrawQueued: async () => {},
		noteCeiling: async (_tx, _id, owner) => {
			stopped.push(owner);
		},
	};
	const look = defineExtension({
		name: "look",
		tools: [
			defineTool({
				name: "look",
				description: "Look again.",
				parameters: obj({}),
				replay: "safe",
				execute: async () => ({ output: [{ type: "text", text: "Nothing new." }] }),
			}),
		],
	});
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(dollarEach(faux.provider));
	const registry = createRegistry();
	const extensions = [look, limitsExtension(needs)];
	for (const extension of extensions) {
		registry.install(extension);
	}
	const storage = new MemoryStorage();
	const now = () => Date.parse("2029-03-06T09:00:00Z");
	const harness = await Harness.open(
		storage,
		{ models, registry, settings: { extensions }, now, conversationCreated: (tx, { id }) => startSpend(tx, id) },
		context,
	);
	const costs = ledger({ ...needs, harness, storage, context, now });
	const alerts = budgetAlerts({ ...needs, costs });
	try {
		await costs.setLimits({ budget: 1, ceiling: 1 });
		const { provider, id: modelId } = faux.getModel();
		const root = await harness.root(context, { agent: { model: { provider, modelId } } });
		// The first request costs all the conversation may: the second is never made.
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("look", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("Nothing new."),
		]);
		await (await root.submit({ type: "input", content: "Anything new?" }, context)).wait(context);
		await costs.flush();
		assert.deepEqual(stopped, [false], "the run is Léa's, who can't raise the limit");
		assert.equal(faux.state.callCount, 1);

		const { total, people } = await costs.report(await needs.people());
		assert.equal(total, 1);
		assert.deepEqual(people, [{ email: LEA, name: "Léa", spent: 1 }]);

		await costs.setLimits({ ceiling: null, personCaps: { [LEA]: 1 } }, [OWNER]);
		const refused = (person: string) => harness.commit((tx) => costs.refusalIn(tx, root.id, person), context);
		assert.deepEqual([await refused(LEA), await refused(OWNER)], ["person", undefined]);

		await alerts.settled();
		assert.deepEqual(notices.at(-1), {
			title: "Budget mensuel",
			body: "En mars, les dépenses ont dépassé 100\u00a0% du budget.",
			path: "/usage/2029-03",
			tag: "usage-2029-03-100",
		});
	} finally {
		await costs.close();
		await harness.close(context);
	}
});
