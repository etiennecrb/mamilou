// What becomes of every thread when a person or a project changes: the owner's address is another, someone leaves the
// family and who takes over what they shared, a project is given to the family or ends. Each runs inside a commit the
// app opens, which changes the other extensions' things in the same way.

import { type ConversationId, InboxDoc, LiveDoc, type Tx } from "@earendil-works/pi-durable";
import { replaced } from "../../shared/stored.ts";
import type { ConversationsNeeds } from "./conversations-needs.ts";
import type { MessageKinds } from "./message-kinds.ts";
import { forEachThread, isDeleted, threadOwner } from "./threads.ts";

/**
 * Inside a commit, before its first table write: the threads of the person at `from` are those of `to`, and so are the
 * stars and archives in their list. Returns every conversation there is, and how many changed hands.
 */
export async function moveThreads(
	tx: Tx,
	from: string,
	to: string,
): Promise<{ conversations: ConversationId[]; moved: number }> {
	const conversations: ConversationId[] = [];
	let moved = 0;
	await forEachThread(tx, (thread, id) => {
		conversations.push(id);
		if (thread.owner === from) {
			thread.owner = to;
			moved += 1;
		}
		for (const list of ["pinnedBy", "archivedBy"] as const) {
			if (thread[list].includes(from)) {
				thread[list] = replaced(thread[list], from, to);
			}
		}
	});
	return { conversations, moved };
}

/**
 * Whose each thing going on in conversation `id` is, were `owner` the conversation's: the run under way, which is its
 * input's writer's and else the owner's, as `turnPersonOf` in `conversations.ts` says whose turn it is; and each input
 * waiting for its turn (`payerOf`). A routine's run and an input that names nobody fall back on the owner.
 */
async function goingOn(
	tx: Tx,
	id: ConversationId,
	{ payerOf }: Pick<MessageKinds, "payerOf">,
): Promise<((owner: string) => string | undefined)[]> {
	const whose: ((owner: string) => string | undefined)[] = [];
	const run = (await tx.doc(LiveDoc, id)).run;
	if (run !== undefined) {
		const first = run.first === undefined ? undefined : await tx.entry(run.first);
		whose.push((owner) => payerOf(first, owner) ?? owner);
	}
	for (const item of (await tx.doc(InboxDoc, id)).items) {
		if (item.mode !== "write") {
			whose.push((owner) => payerOf(item.entry, owner));
		}
	}
	return whose;
}

/**
 * Inside the commit that removes `leaver` from the family, before its first table write, once their private
 * conversations are deleted: those they shared stay, with every message, and are `heir`'s from then on; and no thread,
 * whoever's, is starred or archived by them any more. A thread is stored whole, so no older revision of one that stays
 * names them.
 *
 * Nothing under way changes whose it is. A deleted conversation keeps them as its owner, until the next start erases
 * it, or for as long as a branch that stays reads through it: a run still under way there acts as its owner until the
 * caller aborts it, and must never act as the heir, in whose notes it would write. Nobody reads a deleted conversation,
 * its owner included (`readable`). And a shared one stays theirs while a run or a waiting input there is theirs only
 * because the conversation is, as a routine's run is: its tools ask whose turn it is at each call, and would act as
 * the heir from this commit on.
 *
 * `running` are the conversations that stay in which a run or a waiting input is still the leaver's, and `kept` is
 * every conversation not deleted, whoever's. Run again once nothing of theirs goes on, it hands on the shared ones it
 * left theirs.
 */
export async function handOnThreads(
	tx: Tx,
	leaver: string,
	heir: string,
	messages: Pick<MessageKinds, "payerOf">,
): Promise<{ running: ConversationId[]; kept: ConversationId[] }> {
	const running: ConversationId[] = [];
	const kept: ConversationId[] = [];
	await forEachThread(tx, async (thread, id) => {
		for (const list of ["pinnedBy", "archivedBy"] as const) {
			if (thread[list].includes(leaver)) {
				thread[list] = thread[list].filter((person) => person !== leaver);
			}
		}
		if (isDeleted(thread)) {
			return;
		}
		kept.push(id);
		// Only a shared conversation holds an input of someone who is not its owner, and none of theirs is private now.
		const going = thread.shared === true ? await goingOn(tx, id, messages) : [];
		const owner = threadOwner(thread);
		if (going.some((whose) => whose(owner) === leaver)) {
			running.push(id);
		}
		// What is its owner's for want of a writer would change hands with it: until that is over, it stays theirs.
		if (thread.owner === leaver && going.every((whose) => whose(leaver) === whose(heir))) {
			thread.owner = heir;
		}
	});
	return { running, kept };
}

/**
 * Inside a commit, before its first table write: `person`'s deleted conversations in which something still goes on, a
 * run or an input waiting for its turn. A restart resumes the run of one that a branch keeps from being erased.
 */
export async function deletedGoingOn(tx: Tx, person: string): Promise<ConversationId[]> {
	const going: ConversationId[] = [];
	await forEachThread(tx, async (thread, id) => {
		if (thread.owner !== person || !isDeleted(thread)) {
			return;
		}
		const waiting = (await tx.doc(InboxDoc, id)).items.some((item) => item.mode !== "write");
		if (waiting || (await tx.doc(LiveDoc, id)).run !== undefined) {
			going.push(id);
		}
	});
	return going;
}

/** Inside a commit, before its first table write: everyone who owns, starred or archived a thread that is there. */
export async function peopleWithThreads(tx: Tx): Promise<string[]> {
	const people: string[] = [];
	await forEachThread(tx, (thread) => {
		if (!isDeleted(thread)) {
			people.push(...(thread.owner === undefined ? [] : [thread.owner]), ...thread.pinnedBy, ...thread.archivedBy);
		}
	});
	return people;
}

/** Inside a commit, before its first table write: the family reads the threads of `project` from now on. */
export async function shareThreadsOf(tx: Tx, project: number): Promise<void> {
	await forEachThread(tx, (thread) => {
		if (thread.project === project && thread.shared !== true) {
			thread.shared = true;
		}
	});
}

/**
 * Inside a commit, before its first table write: take the threads out of projects `ended`, each with what
 * `leaveProject` takes from it.
 */
export async function endProjects(
	tx: Tx,
	ended: readonly number[],
	leaveProject: ConversationsNeeds["leaveProject"],
): Promise<void> {
	const gone = new Set(ended);
	await forEachThread(tx, async (thread, id) => {
		if (thread.project !== undefined && gone.has(thread.project)) {
			delete thread.project;
			await leaveProject(tx, id);
		}
	});
}
