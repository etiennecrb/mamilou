// The owner's things under a new address: `OWNER_EMAIL` changed, and what was theirs under the one before follows.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import { config } from "../config.ts";
import { moveAppsPerson } from "../extensions/cliquet-apps/apps-lists.ts";
import { moveCliquetPerson } from "../extensions/cliquet-apps/cliquet-people.ts";
import { forEachThread } from "../extensions/conversations/threads.ts";
import { Notes } from "../extensions/notes/notes.ts";
import { Push } from "../extensions/notifications/push.ts";
import { People } from "../extensions/people/people.ts";
import { Routines } from "../extensions/routines/routines.ts";
import { handOverSpend } from "../extensions/usage/usage.ts";
import { monthOf } from "../extensions/usage/usage-model.ts";
import { plain } from "../shared/stored.ts";

const context = BACKGROUND_CONTEXT;

/**
 * Give the owner's things to `to`, when the owner's address of record is another: `OWNER_EMAIL` changed, as when a
 * copy run with the default `me@localhost` is put behind Access. Their notes and projects, their routines, their
 * conversations, the stars and archives in their list, their name, their account in Cliquet, their list of apps and
 * those they hid follow, and so do their cap and their part of this month's spend, as of `at` (`handOverSpend`). What
 * has no owner written down is the owner's whoever that is, so a first start only records the address. Runs at
 * startup, before any request.
 */
export async function handOver(harness: Harness, to: string, at = Date.now()): Promise<void> {
	const from = (await harness.snapshot(People, context))?.owner;
	if (from === to) {
		return;
	}
	const moved = await harness.commit(async (tx) => {
		const people = await tx.doc(People);
		people.owner = to;
		if (from === undefined) {
			return 0;
		}
		let count = 0;
		const notes = await tx.doc(Notes);
		for (const [index, note] of notes.notes.entries()) {
			if (note.owner === from) {
				notes.notes[index] = { ...plain(note), owner: to };
				count += 1;
			}
		}
		const swap = (list: readonly string[]) => [...new Set(list.map((email) => (email === from ? to : email)))];
		const routines = await tx.doc(Routines);
		for (const routine of routines.routines) {
			if (routine.owner === from) {
				routine.owner = to;
				count += 1;
			}
			if (routine.setBy === from) {
				routine.setBy = to;
			}
			if (routine.changedBy === from) {
				routine.changedBy = to;
			}
			if (routine.muted?.includes(from) === true) {
				routine.muted = swap(routine.muted);
			}
		}
		const conversations: ConversationId[] = [];
		await forEachThread(tx, (thread, id) => {
			conversations.push(id);
			if (thread.owner === from) {
				thread.owner = to;
				count += 1;
			}
			if (thread.pinnedBy.includes(from)) {
				thread.pinnedBy = swap(thread.pinnedBy);
			}
			if (thread.archivedBy.includes(from)) {
				thread.archivedBy = swap(thread.archivedBy);
			}
		});
		const name = people.names[from];
		if (name !== undefined) {
			people.names[to] ??= name;
			delete people.names[from];
		}
		const picture = people.pictures?.[from];
		if (people.pictures !== undefined && picture !== undefined) {
			people.pictures[to] ??= picture;
			delete people.pictures[from];
		}
		await handOverSpend(tx, from, to, monthOf(at, config.timeZone), conversations);
		// And their account in Cliquet, whose login and address never change there, with their list of apps and those
		// they hid.
		await moveCliquetPerson(tx, from, to);
		await moveAppsPerson(tx, from, to);
		// And their devices, so their notifications go on without subscribing again.
		const push = await tx.doc(Push);
		if (push.devices.some((device) => device.person === from)) {
			push.devices = push.devices.map((device) => (device.person === from ? { ...device, person: to } : { ...device }));
		}
		return count;
	}, context);
	if (from !== undefined) {
		console.log(`the owner is ${to} now: ${moved} conversation(s) and note(s) of ${from} are theirs`);
	}
}
