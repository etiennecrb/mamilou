// The actions menu every row and header uses: Basecoat's dropdown menu behind a ghost icon button.
import type { Child } from "hono/jsx";
import { EllipsisIcon } from "./icons.tsx";

/**
 * A Basecoat dropdown of `role="menu"` items, opened by a ghost icon button and aligned to its end. `id` names its
 * trigger (`<id>-trigger`) and popover (`<id>-popover`), `menu` the list the trigger controls. A header's menu
 * has a `tooltip`; a row's has none, since a tooltip at a row's end widens a scrolling sidebar.
 */
export function ActionsMenu({
	id,
	menu,
	label,
	tooltip,
	class: extra,
	keepSidebar,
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
	children: Child;
}) {
	return (
		<div
			class={extra === undefined ? "dropdown-menu" : `dropdown-menu ${extra}`}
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
				data-side={tooltip === undefined ? undefined : "bottom"}
				data-align={tooltip === undefined ? undefined : "end"}
			>
				<EllipsisIcon />
			</button>
			<div data-popover id={`${id}-popover`} aria-hidden="true" data-align="end">
				<div role="menu" id={menu} aria-labelledby={`${id}-trigger`}>
					{children}
				</div>
			</div>
		</div>
	);
}
