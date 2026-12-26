// The dialog every confirmation and form opens in: Basecoat's, on a native <dialog> that app/dialogs.js opens and
// closes.
import type { Child } from "hono/jsx";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { XIcon } from "./icons.tsx";

/**
 * A Basecoat dialog. `header` holds its title, whose id is `labelledBy`, and the line under it, whose id is
 * `describedBy`; `children` its section and footer. An `alert` asks before something is done. `close` labels the
 * corner's close button; a dialog that only asks has none, and is closed by its answer. `class` is added to the
 * dialog's own, for one laid out its own way.
 */
export function Dialog({
	id,
	class: className,
	labelledBy,
	describedBy,
	alert,
	header,
	close,
	children,
}: {
	id: string;
	class?: string;
	labelledBy: string;
	describedBy?: string;
	alert?: boolean;
	header: Child;
	close?: string;
	children: Child;
}) {
	return (
		<dialog
			id={id}
			class={className === undefined ? "dialog" : `dialog ${className}`}
			role={alert ? "alertdialog" : undefined}
			aria-labelledby={labelledBy}
			aria-describedby={describedBy}
		>
			<div>
				<header>{header}</header>
				{children}
				{close !== undefined && (
					<button
						class="btn"
						data-variant="ghost"
						data-size="icon-sm"
						type="button"
						data-dialog-close
						aria-label={close}
					>
						<XIcon />
					</button>
				)}
			</div>
		</dialog>
	);
}

/** Cancel, in a dialog's footer: it closes the dialog, with nothing done. */
export function DialogCancel({ language }: { language: Language }) {
	return (
		<button class="btn" data-variant="outline" type="button" data-dialog-close>
			{t(language, "cancel")}
		</button>
	);
}
