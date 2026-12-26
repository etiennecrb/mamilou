// The people whose removal from the family is under way, which the app takes out of everything (`removal.ts`).

import type { Context } from "@earendil-works/chord/context";
import { defineDoc, type Harness, type Tx } from "@earendil-works/pi-durable";

/**
 * The people removed whose removal is not over, by address, each with when they were removed: what was under way for
 * them may still go on, and a conversation it goes on in may still be theirs. From the commit that removes them to the
 * one that finds nothing more of theirs; a start, or the night, finishes one that was interrupted.
 */
type RemovalsData = { people: Record<string, { at: number }> };

/** A line or two, for a minute after a removal: every change is stored whole. */
export const Removals = defineDoc<RemovalsData>({
	kind: "people.removals",
	version: 1,
	scope: "session",
	initial: () => ({ people: {} }),
	checkpointWhen: () => true,
});

/** When each removal that is not over began, by the address of the person removed. */
type Begun = Record<string, number>;

const begunIn = ({ people }: Readonly<RemovalsData>): Begun =>
	Object.fromEntries(Object.entries(people).map(([person, { at }]) => [person, at]));

/** When each removal that is not over began, by address. */
export async function readRemovals(read: Pick<Harness, "snapshot">, context: Context): Promise<Begun> {
	return begunIn((await read.snapshot(Removals, context)) ?? Removals.definition.initial());
}

/** When each removal that is not over began, by address, inside a commit, before its first table write. */
export async function removalsIn(tx: Tx): Promise<Begun> {
	return begunIn(await tx.doc(Removals));
}

/** Inside the commit that removes `person`, before its first table write: their removal begins, `at` that time. */
export async function beginRemoval(tx: Tx, person: string, at: number): Promise<void> {
	(await tx.doc(Removals)).people[person] = { at };
}

/** Inside a commit, before its first table write: the removal of `person` is over. */
export async function endRemoval(tx: Tx, person: string): Promise<void> {
	delete (await tx.doc(Removals)).people[person];
}
