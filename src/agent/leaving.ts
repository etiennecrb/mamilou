// What a person who left the family loses in the app, all in one commit: everything kept for them but what they shared,
// which is the administrator's from then on. What goes of each thing is said where that thing is kept; this puts it
// together, and lists whom something is kept for. When the commit runs, and what follows it, is `removal.ts`'s.

import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import { forgetModesOf, peopleWithModes } from "../extensions/approvals/modes.ts";
import { peopleWithApps, removeAppsPerson } from "../extensions/cliquet-apps/apps-lists.ts";
import {
	type Connection,
	forgetConnectionsOf,
	peopleWithConnections,
} from "../extensions/connectors/connector-model.ts";
import { deletedGoingOn, peopleWithThreads } from "../extensions/conversations/thread-owners.ts";
import { peopleWithNotes } from "../extensions/notes/notes.ts";
import { forgetDevices, peopleWithDevices } from "../extensions/notifications/push.ts";
import { forgetProfile, peopleWithProfile } from "../extensions/people/people.ts";
import { type DroppedRoutines, peopleWithRoutines, removeFromRoutines } from "../extensions/routines/routines.ts";
import { foldSpend, peopleWithSpend } from "../extensions/usage/usage.ts";
import { removeThreadsOf } from "./forget.ts";
import { removeNotesOf } from "./notebook.ts";

/** What the commit that removes a person leaves to do (`removePerson`). */
export type LeftToDo = {
	/** Whether something of theirs went on until now: `deleted` or `staying` names a conversation. */
	going: boolean;
	/** The clocks of the routines that went, to stop. */
	clocks: DroppedRoutines["clocks"];
	/** Their conversations this deleted, and those deleted before in which something still goes on. */
	deleted: ConversationId[];
	/** The conversations that stay in which something under way is theirs. */
	staying: ConversationId[];
	/** Every conversation that stays, whoever's: those whose spend may name them. */
	kept: ConversationId[];
	/** What they had connected, by connector, still sealed: to close and to revoke. */
	forgotten: Record<string, Connection>;
};

/**
 * Inside a commit, before its first table write, take `leaver` out of the family: their routines, private
 * conversations, notes, name, picture, devices, connections, cap and account in Cliquet go, and what they shared is
 * `heir`'s. `months` are those with records of spend. Routines go first: forgetting the conversations takes them out
 * of the runs this reads. Run again, it takes out only what was made as them since, and hands on the conversations it
 * left theirs because something of theirs went on there (`removeThreadsOf`).
 */
export async function removePerson(tx: Tx, leaver: string, heir: string, months: readonly string[]): Promise<LeftToDo> {
	const { clocks, running } = await removeFromRoutines(tx, leaver, heir);
	const threads = await removeThreadsOf(tx, leaver, heir);
	await removeNotesOf(tx, leaver);
	await foldSpend(tx, leaver, heir, months, threads.kept);
	await forgetProfile(tx, leaver);
	await forgetDevices(tx, leaver);
	const forgotten = await forgetConnectionsOf(tx, leaver);
	await forgetModesOf(tx, leaver);
	await removeAppsPerson(tx, leaver);
	// Those deleted before, too.
	const deleted = new Set([...threads.stopped, ...(await deletedGoingOn(tx, leaver))]);
	const kept = new Set(threads.kept);
	const staying = [...new Set([...threads.running, ...running])].filter((id) => kept.has(id));
	const going = deleted.size + staying.length > 0;
	return { going, clocks, deleted: [...deleted], staying, kept: threads.kept, forgotten };
}

/**
 * Inside a commit, before its first table write: the address of everyone something is kept for that `removePerson`
 * takes out, the administrator included, `months` being those with records of spend. Each source here is one a writer
 * there clears, so nobody removed is found again. Not who only wrote in what is someone else's, as a message, a note's
 * history or a routine they set up says: that stays.
 */
export async function keptFor(tx: Tx, months: readonly string[]): Promise<Set<string>> {
	return new Set([
		...(await peopleWithProfile(tx)),
		...(await peopleWithSpend(tx, months)),
		...(await peopleWithThreads(tx)),
		...(await peopleWithNotes(tx)),
		...(await peopleWithRoutines(tx)),
		...(await peopleWithConnections(tx)),
		...(await peopleWithModes(tx)),
		...(await peopleWithDevices(tx)),
		...(await peopleWithApps(tx)),
	]);
}
