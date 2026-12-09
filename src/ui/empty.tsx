// What a list says when it has nothing in it yet, on every page that lists something: the notes, the schedules, the
// apps, the documents, a project's conversations and the connectors the owner added.
import type { Child } from "hono/jsx";
import { PlusIcon } from "./icons.tsx";

/**
 * An empty list: its kind's icon in a soft round tile, one sentence, and what to do about it when there is a page for
 * that (`action`), such as starting a conversation. Never a New note or a New schedule: Mamilou starts those.
 */
export function EmptyState({
	icon,
	text,
	action,
}: {
	icon: Child;
	text: string;
	action?: { href: string; label: string };
}) {
	return (
		<div class="empty-state">
			<span class="empty-state-icon">{icon}</span>
			<p class="empty-state-text">{text}</p>
			{action !== undefined && (
				<a class="btn" data-variant="outline" data-size="sm" href={action.href}>
					<PlusIcon />
					{action.label}
				</a>
			)}
		</div>
	);
}
