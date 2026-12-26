// The ledger and its limits on Pi Durable alone, without the app: what an answer costs is charged to who asked for it,
// the owner hears of the budget, a run stops at its conversation's ceiling, and a cap refuses the next input.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { budgetAlerts } from "../src/extensions/usage/budget-alerts.ts";
import { limitsExtension } from "../src/extensions/usage/caps.ts";
import { ledger } from "../src/extensions/usage/usage.ts";
import { startSpend } from "../src/extensions/usage/usage-model.ts";
import type { UsageNeeds } from "../src/extensions/usage/usage-needs.ts";
import { alone } from "./alone-fixture.ts";

const OWNER = "me@localhost";
const LEA = "lea@localhost";

test("an answer is charged to who asked, the owner hears of the budget, and the limits stop what comes next", async () => {
	const notices: ReturnType<Parameters<UsageNeeds["notifyOwner"]>[0]>[] = [];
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
		endsRun: async () => false,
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
	const now = () => Date.parse("2029-03-06T09:00:00Z");
	const { harness, storage, root, send, close } = await alone([look, limitsExtension(needs)], {
		cost: 1,
		now,
		conversationCreated: (tx, { id }) => startSpend(tx, id),
	});
	const costs = ledger({ ...needs, harness, storage, context, now });
	const alerts = budgetAlerts({ ...needs, costs });
	try {
		await costs.setLimits({ budget: 1, ceiling: 1 });
		// The first request costs all the conversation may: the second is never made.
		let went = false;
		await send([
			fauxAssistantMessage(fauxToolCall("look", {}), { stopReason: "toolUse" }),
			() => {
				went = true;
				return fauxAssistantMessage("Nothing new.");
			},
		]);
		await costs.flush();
		assert.deepEqual(stopped, [false], "the run is Léa's, who can't raise the limit");
		assert.equal(went, false);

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
		await close();
	}
});
