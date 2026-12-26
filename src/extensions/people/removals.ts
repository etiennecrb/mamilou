// The people whose removal from the family is under way, which the app takes out of everything (`removal.ts`).

import { defineDoc } from "@earendil-works/pi-durable";

/**
 * The people removed whose removal is not over, by address, each with when they were removed: what was under way for
 * them may still go on, and a conversation it goes on in may still be theirs. From the commit that removes them to the
 * one that finds nothing more of theirs; a start, or the night, finishes one that was interrupted.
 */
export type RemovalsData = { people: Record<string, { at: number }> };

/** A line or two, for a minute after a removal: every change is stored whole. */
export const Removals = defineDoc<RemovalsData>({
	kind: "people.removals",
	version: 1,
	scope: "session",
	initial: () => ({ people: {} }),
	checkpointWhen: () => true,
});
