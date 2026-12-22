// A part of a page that opens in place: a note's earlier versions, the archive, the trash, archived schedules, a
// schedule's prompt, a connector's tools, a long argument on a card.

import type { Child } from "hono/jsx";
import { ChevronRightIcon } from "./icons.tsx";

/**
 * A part that opens in place. Its line turns its chevron when open, so it reads as something to open. The id lets the
 * page keep it open across snapshots (app/morph.js) and visits (app/transcript.js).
 */
export function Fold({
	id,
	label,
	class: kind,
	open,
	children,
}: {
	id: string;
	/** Its line: words, or a version's line of who changed it when. */
	label: Child;
	/** Open from the start, as a form refused with what was typed is. */
	open?: boolean;
	/** A class of its own beside `notes-fold`, for a fold set closer to what it opens. */
	class?: string;
	children: Child;
}) {
	return (
		<details id={id} class={kind === undefined ? "notes-fold" : `notes-fold ${kind}`} open={open}>
			<summary>
				<span class="notes-chevron">
					<ChevronRightIcon />
				</span>
				<span>{label}</span>
			</summary>
			<div class="notes-fold-content">{children}</div>
		</details>
	);
}
