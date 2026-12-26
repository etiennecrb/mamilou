// A yes on the card of a proposed routine, as the page posts it, once its call has done what it says.
import assert from "node:assert/strict";
import { contentText } from "@earendil-works/pi-ai";
import type { Conversation } from "@earendil-works/pi-durable";
import type { openAgent } from "../src/agent/agent.ts";
import { toolResultIn } from "../src/extensions/conversations/transcript.ts";
import type { RoutineChoice } from "../src/extensions/routines/routine-tools.ts";
import { ROUTINE_PROPOSAL_TOOLS } from "../src/extensions/routines/routines.ts";
import { until } from "./until.ts";

type Person = ReturnType<Awaited<ReturnType<typeof openAgent>>["as"]>;

/** Approves call `call` of `conversation` as `me`, with what they pick on its card; what the call then says. */
export async function approveRoutine(
	me: Person,
	conversation: Conversation,
	call: string,
	choice: RoutineChoice = {},
): Promise<string> {
	const picked = { language: "en" as const, ...choice };
	assert.equal(await me.approve(conversation, call, ROUTINE_PROPOSAL_TOOLS, "once", picked), "sent");
	const result = () => toolResultIn(conversation, call, 50);
	await until(async () => (await result()) !== undefined, "the call's result");
	const said = await result();
	assert.ok(said !== undefined);
	assert.equal(said.isError, false);
	return contentText(said.content);
}
