// How far a conversation's run is, as Pi Durable keeps it (`pi.live`). Once its last answer or its last round of tools is
// stored, a run is held there a moment, until what its extensions ask to do after it is done (`afterRun`): it reads no
// more, writes no more, and then ends.

import type { LiveState } from "@earendil-works/pi-durable";

/** Whether `live` has a run that still has a step to take: not one held after its last, which is over for everyone. */
export const goesOn = (live: Pick<LiveState, "run"> | undefined): boolean =>
	live?.run !== undefined && live.run.afterRun === undefined;
