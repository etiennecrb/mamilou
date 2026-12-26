// What a person who left the family loses in the app, all in one commit: everything kept for them but what they shared,
// which is the administrator's from then on. What goes of each thing is said where that thing is kept; this puts it
// together, and lists whom something is kept for. When the commit runs, and what follows it, is `removal.ts`'s.

import { type ConversationId, InboxDoc, LiveDoc, type Tx } from "@earendil-works/pi-durable";
import { forgetModesOf, Modes } from "../extensions/approvals/modes.ts";
import { removeAppsPerson } from "../extensions/cliquet-apps/apps-lists.ts";
import { AppsDoc } from "../extensions/cliquet-apps/apps-model.ts";
import { CliquetPeople } from "../extensions/cliquet-apps/cliquet-people.ts";
import {
	type Connection,
	Connections,
	forgetConnectionsOf,
	SignInsDoc,
} from "../extensions/connectors/connector-model.ts";
import { forEachThread } from "../extensions/conversations/threads.ts";
import { Notes } from "../extensions/notes/notes.ts";
import { forgetDevices, Push } from "../extensions/notifications/push.ts";
import { forgetProfile, People } from "../extensions/people/people.ts";
import { type DroppedRoutines, Routines, removeFromRoutines } from "../extensions/routines/routines.ts";
import { foldSpend } from "../extensions/usage/usage.ts";
import { UsageLimits } from "../extensions/usage/usage-limits.ts";
import { UsageMonth } from "../extensions/usage/usage-model.ts";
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
	// Those deleted before, too: a restart resumes the run of one that a branch keeps from being erased.
	const deleted = new Set(threads.stopped);
	const kept = new Set(threads.kept);
	await forEachThread(tx, async (thread, id) => {
		if (thread.owner === leaver && !kept.has(id)) {
			const waiting = (await tx.doc(InboxDoc, id)).items.some((item) => item.mode !== "write");
			if (waiting || (await tx.doc(LiveDoc, id)).run !== undefined) {
				deleted.add(id);
			}
		}
	});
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
	const found = new Set<string>();
	/** The addresses a record has something under: an empty one is what a change taken back leaves. */
	const add = (record: Readonly<Record<string, object>> | undefined) => {
		for (const [email, kept] of Object.entries(record ?? {})) {
			if (Object.keys(kept).length > 0) {
				found.add(email);
			}
		}
	};
	const addAll = (emails: Iterable<string | undefined>) => {
		for (const email of emails) {
			if (email !== undefined) {
				found.add(email);
			}
		}
	};
	const { names, pictures } = await tx.doc(People);
	addAll([...Object.keys(names), ...Object.keys(pictures ?? {})]);
	addAll(Object.keys((await tx.doc(UsageLimits)).personCaps));
	for (const month of months) {
		addAll(Object.keys((await tx.doc(UsageMonth, month, null)).people));
	}
	await forEachThread(tx, ({ owner, visibility, pinnedBy, archivedBy }) => {
		if (visibility !== "deleted" && visibility !== "tombstone") {
			addAll([owner, ...pinnedBy, ...archivedBy]);
		}
	});
	addAll((await tx.doc(Notes)).notes.map((note) => note.owner));
	for (const { owner, changedBy, muted } of (await tx.doc(Routines)).routines) {
		addAll([owner ?? changedBy, ...(muted ?? [])]);
	}
	const signIns = await tx.doc(SignInsDoc);
	add(signIns.people);
	addAll(Object.values(signIns.pending).map((pending) => pending.person));
	add((await tx.doc(Connections)).people);
	add((await tx.doc(Modes)).people);
	addAll((await tx.doc(Push)).devices.map((device) => device.person));
	add((await tx.doc(CliquetPeople)).people);
	const apps = await tx.doc(AppsDoc);
	add(apps.people);
	add(apps.hidden);
	return found;
}
