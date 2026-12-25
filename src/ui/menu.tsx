// The actions menu every row and header uses: Basecoat's dropdown menu behind a ghost icon button.
import type { Child } from "hono/jsx";
import { EllipsisIcon } from "./icons.tsx";

/**
 * A Basecoat dropdown of `role="menu"` items, opened by a ghost icon button and aligned to its end, or its start. `id`
 * names its trigger (`<id>-trigger`) and popover (`<id>-popover`), `menu` the list the trigger controls. A header's
 * menu has a `tooltip`, on the side its menu opens, where there is room for it; a row's has none, since a tooltip at
 * a row's end widens a scrolling sidebar. A `note` is quiet text above the items, which describes the list to a
 * screen reader. The whole has an id too (`<id>-dropdown`), for the morphs to keep it together: once a row went, the
 * next one's button would end up in the menu of the one gone, and open nothing.
 */
export function ActionsMenu({
	id,
	menu,
	label,
	tooltip,
	class: extra,
	keepSidebar,
	align = "end",
	side,
	note,
	children,
}: {
	id: string;
	menu: string;
	/** What the trigger says to a screen reader. */
	label: string;
	tooltip?: string;
	/** Classes beside `dropdown-menu`. */
	class?: string;
	/** In the sidebar: a phone's sidebar closes on any button inside it, and the menu, and its dialogs, keep it open. */
	keepSidebar?: boolean;
	/** Which of the trigger's edges the popover, and its tooltip, line up with. */
	align?: "start" | "end";
	/** Where the popover, and its tooltip, open: below its trigger unless said. */
	side?: "top";
	note?: Child;
	children: Child;
}) {
	return (
		<div
			class={extra === undefined ? "dropdown-menu" : `dropdown-menu ${extra}`}
			id={`${id}-dropdown`}
			data-keep-mobile-sidebar-open={keepSidebar}
		>
			<button
				type="button"
				class="btn"
				data-variant="ghost"
				data-size="icon-sm"
				id={`${id}-trigger`}
				aria-haspopup="menu"
				aria-controls={menu}
				aria-expanded="false"
				aria-label={label}
				data-tooltip={tooltip}
				data-side={tooltip === undefined ? undefined : (side ?? "bottom")}
				data-align={tooltip === undefined ? undefined : align}
			>
				<EllipsisIcon />
			</button>
			<div data-popover id={`${id}-popover`} aria-hidden="true" data-side={side} data-align={align}>
				{note !== undefined && (
					<p class="menu-note" id={`${id}-note`}>
						{note}
					</p>
				)}
				<div
					role="menu"
					id={menu}
					aria-labelledby={`${id}-trigger`}
					aria-describedby={note === undefined ? undefined : `${id}-note`}
				>
					{children}
				</div>
			</div>
		</div>
	);
}
