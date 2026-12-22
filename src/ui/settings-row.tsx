// The rows of Settings' cards: one that sets something, and one that leads to a page.

import type { Child } from "hono/jsx";
import { ChevronRightIcon } from "./icons.tsx";

/**
 * A row of a settings card: what it is (`label`, for its control when `labelFor` names it) and a muted line under it,
 * then its control at the end, which goes under them where the row is too narrow for both. `lead` is an icon or a
 * picture before them; `hint` may be several lines, which app/settings.js shows one at a time. `below` takes the row's
 * width under them, as a field does.
 */
export function SettingsRow({
	id,
	label,
	labelFor,
	hint,
	hintId,
	lead,
	children,
	below,
}: {
	id?: string;
	label: Child;
	labelFor?: string;
	hint?: Child;
	hintId?: string;
	lead?: Child;
	children?: Child;
	below?: Child;
}) {
	return (
		<div class="settings-row" id={id}>
			{lead !== undefined && <span class="settings-row-lead">{lead}</span>}
			<div class="settings-row-text">
				{labelFor === undefined ? (
					<span class="settings-row-label">{label}</span>
				) : (
					<label class="settings-row-label" for={labelFor}>
						{label}
					</label>
				)}
				{hint !== undefined && (
					<div class="settings-row-hint" id={hintId}>
						{hint}
					</div>
				)}
			</div>
			{children !== undefined && <div class="settings-row-control">{children}</div>}
			{below}
		</div>
	);
}

/** A row that leads to a page. Without an icon (`lead`), its words line up with those of the row above it. */
export function SettingsLink({
	href,
	lead,
	label,
	hint,
}: {
	href: string;
	lead?: Child;
	label: string;
	hint?: string;
}) {
	return (
		<a class="settings-row settings-row-link" href={href}>
			{lead === undefined ? (
				<span class="settings-row-lead w-4" aria-hidden="true" />
			) : (
				<span class="settings-row-lead">{lead}</span>
			)}
			<span class="settings-row-text">
				<span class="settings-row-label">{label}</span>
				{hint !== undefined && <span class="settings-row-hint">{hint}</span>}
			</span>
			<span class="settings-row-chevron">
				<ChevronRightIcon />
			</span>
		</a>
	);
}
