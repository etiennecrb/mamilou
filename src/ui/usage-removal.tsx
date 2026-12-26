// The end of the owner's usage page, this month only: the people who can be removed from the family, each through a
// dialog that says what goes and what stays, asks for their address again, and says after what the removal did.

import type { Removal, RemovalRefusal, Removed } from "../agent/removal.ts";
import { appName } from "../extensions/cliquet-apps/apps-model.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { CheckIcon, XIcon } from "./icons.tsx";
import { type Named, personId } from "./usage-limits.tsx";

/** Where the dialog that removes a person is on the page: outside its content, which live updates send again. */
const REMOVAL_ID = "usage-removal";

/**
 * Those who can be removed from the family, a button each that opens the dialog and does nothing else: app/usage.js
 * opens it once what it says of that person came back.
 */
export function Removable({ people, language }: { people: readonly Named[]; language: Language }) {
	return (
		<section class="note-section" aria-labelledby="usage-remove">
			<h2 id="usage-remove" class="library-title" tabindex={-1}>
				{t(language, "usageRemove")}
			</h2>
			<p class="text-xs text-muted-foreground">{t(language, "usageRemoveHint")}</p>
			<ul class="divide-y rounded-lg border">
				{people.map(({ email, name }) => (
					<li class="flex items-center gap-3 px-3 py-2">
						<span class="flex min-w-0 flex-1 flex-col text-sm">
							<span class="truncate">{name}</span>
							{name !== email && <span class="truncate text-xs text-muted-foreground">{email}</span>}
						</span>
						<button
							class="btn"
							id={personId("remove", email)}
							data-variant="outline"
							data-size="sm"
							type="button"
							aria-haspopup="dialog"
							aria-label={t(language, "usageRemoveOf", { name })}
							hx-get={`/usage/removal?email=${encodeURIComponent(email)}`}
							hx-target={`#${REMOVAL_ID}`}
							hx-swap="innerHTML"
						>
							{t(language, "usageRemoveOpen")}
						</button>
					</li>
				))}
			</ul>
		</section>
	);
}

/** The dialog that removes a person, empty until a button of the page fills it with that person's (`RemovalView`). */
export function RemovalDialog() {
	return (
		<dialog
			id={REMOVAL_ID}
			class="dialog"
			role="alertdialog"
			aria-labelledby="usage-removal-title"
			aria-describedby="usage-removal-detail"
		/>
	);
}

/** Why each person who is not removed is not, for the owner. */
const REMOVAL_REFUSALS: Record<RemovalRefusal, MessageKey> = {
	owner: "usageRemoveOwner",
	appsAccount: "usageRemoveAppsAccount",
	family: "usageRemoveFamily",
	unknown: "usageRemoveUnknown",
};

/** `count` things in a line's words, `one` or `many`; no line for none. */
function counted(language: Language, count: number, one: MessageKey, many: MessageKey): string[] {
	return count === 0 ? [] : [t(language, count === 1 ? one : many, { count })];
}

/** A part of what a removal does, a title over its lines; nothing without a line. */
function RemovalPart({ title, lines }: { title: string; lines: readonly string[] }) {
	if (lines.length === 0) {
		return null;
	}
	return (
		<div class="grid gap-1">
			<h3 class="font-medium">{title}</h3>
			<ul class="list-disc ps-5 text-muted-foreground">
				{lines.map((line) => (
					<li class="break-words">{line}</li>
				))}
			</ul>
		</div>
	);
}

/**
 * The dialog's content for the person at `email`: what removing them deletes, what becomes the owner's and what stays,
 * then their address to type again, which the route checks. `mistyped` is what was typed that is not it, shown again.
 * When they are not removed, it says why, with nothing to confirm.
 */
export function RemovalView({
	email,
	removal,
	mistyped,
	language,
}: {
	email: string;
	removal: Removal;
	mistyped?: string;
	language: Language;
}) {
	if (removal.refused !== undefined) {
		return (
			<div>
				<header>
					<h2 id="usage-removal-title" class="break-words">
						{t(language, "usageRemoveRefused", { email })}
					</h2>
					<p id="usage-removal-detail">{t(language, REMOVAL_REFUSALS[removal.refused])}</p>
				</header>
				<footer>
					<button class="btn" data-variant="outline" type="button" data-dialog-close>
						{t(language, "close")}
					</button>
				</footer>
			</div>
		);
	}
	const { name, conversations, notes, projects, routines, apps } = removal;
	const refused = mistyped !== undefined;
	return (
		<div>
			<header>
				<h2 id="usage-removal-title" class="break-words">
					{t(language, "usageRemoveTitle", { name })}
				</h2>
				<p id="usage-removal-detail" class="break-words">
					{t(language, "usageRemoveDetail", { email })}
				</p>
			</header>
			{/* Scrolls on its own, so the field and the buttons under it stay in sight on a phone: what may be cut there
			    comes last. It takes the focus, so the keys scroll it too. */}
			<section class="dialog-scroll grid gap-3 text-sm" tabindex={0} aria-label={t(language, "usageRemoveList")}>
				<p class="break-words">{t(language, "usageRemoveSignIn", { name })}</p>
				<RemovalPart
					title={t(language, "usageRemoveDeleted")}
					lines={[
						...counted(language, conversations.private, "usageRemoveChatsOne", "usageRemoveChatsMany"),
						...counted(language, notes, "usageRemoveNotesOne", "usageRemoveNotesMany"),
						...counted(language, projects, "usageRemoveProjectsOne", "usageRemoveProjectsMany"),
						...counted(language, routines.own, "usageRemoveTasksOne", "usageRemoveTasksMany"),
						...counted(language, apps.own, "usageRemoveAppsOne", "usageRemoveAppsMany"),
						t(language, "usageRemoveRest"),
					]}
				/>
				<RemovalPart
					title={t(language, "usageRemoveYours")}
					lines={[
						...counted(language, conversations.shared, "usageRemoveSharedOne", "usageRemoveSharedMany"),
						...counted(language, routines.family, "usageRemoveFamilyTasksOne", "usageRemoveFamilyTasksMany"),
					]}
				/>
				<RemovalPart
					title={t(language, "usageRemoveStays")}
					lines={[
						...(apps.shared.length === 0
							? []
							: [
									t(language, apps.shared.length === 1 ? "usageRemoveStaysApp" : "usageRemoveStaysApps", {
										apps: apps.shared.map(appName).join(", "),
									}),
								]),
						t(language, "usageRemoveStaysName"),
						t(language, "usageRemoveStaysSpend"),
					]}
				/>
			</section>
			<form
				id="usage-removal-form"
				class="grid gap-1.5"
				hx-post="/usage/removal"
				hx-target={`#${REMOVAL_ID}`}
				hx-swap="innerHTML"
				hx-disabled-elt="#usage-removal-confirm"
			>
				<input type="hidden" name="email" value={email} />
				<label class="label block break-words" for="usage-removal-typed">
					{t(language, "usageRemoveType", { email })}
				</label>
				<input
					class="input"
					id="usage-removal-typed"
					name="confirm"
					type="text"
					inputmode="email"
					autocomplete="off"
					autocapitalize="off"
					spellcheck={false}
					required
					autofocus
					value={mistyped}
					aria-invalid={refused ? "true" : undefined}
					aria-describedby={refused ? "usage-removal-error" : undefined}
				/>
				{refused && (
					<p id="usage-removal-error" class="text-sm break-words text-destructive">
						{t(language, "usageRemoveMismatch", { email })}
					</p>
				)}
			</form>
			<footer>
				<button class="btn" data-variant="outline" type="button" data-dialog-close>
					{t(language, "cancel")}
				</button>
				<button
					class="btn"
					id="usage-removal-confirm"
					data-variant="destructive"
					type="submit"
					form="usage-removal-form"
				>
					{t(language, "usageRemoveConfirm")}
				</button>
			</footer>
		</div>
	);
}

/**
 * What a removal did, sent beside the page's content: a toast, since the live updates that follow a removal would take
 * a line of the page away at once. It stays until it is closed.
 */
export function RemovedNotice({ name, removed, language }: { name: string; removed: Removed; language: Language }) {
	return (
		<div hx-swap-oob="beforeend:#toaster">
			<div class="toast" data-category="success" data-duration="-1">
				<div class="toast-content" role="status" aria-atomic="true">
					<CheckIcon />
					<section>
						<h2>{t(language, "usageRemoved", { name })}</h2>
						<p>
							{[
								t(language, "usageRemovedDetail"),
								...(removed.stopping ? [t(language, "usageRemovedStopping")] : []),
								...(removed.appsPending ? [t(language, "usageRemovedApps")] : []),
							].join(" ")}
						</p>
					</section>
					<footer>
						<button
							class="btn"
							data-variant="ghost"
							data-size="icon-sm"
							type="button"
							aria-label={t(language, "close")}
						>
							<XIcon />
						</button>
					</footer>
				</div>
			</div>
		</div>
	);
}
