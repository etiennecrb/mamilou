import type { Child } from "hono/jsx";
import { connectorCopy } from "../agent/built-in-connectors.ts";
import type { ConnectorSwitch } from "../extensions/connectors/connector-model.ts";
import type { ModelPicker } from "../extensions/conversations/model-choice.ts";
import type { ConversationCost } from "../extensions/usage/usage.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import {
	ArrowUpIcon,
	CheckIcon,
	ChevronDownIcon,
	CircleDollarSignIcon,
	ConnectorIcon,
	FileTextIcon,
	FolderIcon,
	LoaderIcon,
	MicIcon,
	PaperclipIcon,
	PlusIcon,
	StopIcon,
	TrashIcon,
} from "./icons.tsx";
import { PendingMessageTemplate } from "./message.tsx";
import { moneyOf } from "./money.ts";
import { LivePart } from "./parts.tsx";
import { UploadTemplate } from "./uploads.tsx";

/** What the composer's menus offer a chat: one open, or a new one's draft. */
export type Menus = {
	/**
	 * The library switch, with a sandbox: whether the chat reads the library, and where a conversation's switch posts
	 * (none on a draft, whose first message carries it).
	 */
	library?: { on: boolean; post?: string };
	/**
	 * The connectors' switches (`connectors.ts`), those that are set up: what the chat has, and where a conversation's
	 * switches post, each at `<post>/<id>` (none on a draft, whose first message carries them as `connector-<id>`).
	 */
	connectors?: { switches: readonly ConnectorSwitch[]; post?: string };
	/**
	 * The entries of MODELS (`model-choice.ts`), and where a conversation's pick posts (none on a draft, whose first
	 * message carries it as `model`). With one entry, there is nothing to pick and no picker.
	 */
	model?: { picker: ModelPicker; post?: string };
	language: Language;
};

/**
 * The message composer: one rounded card, the files attached to the message on top, then the text, then a row of its
 * buttons, which a phone's composer at rest shares with the text (app.css). app/composer.js uploads each file as it is
 * picked, dropped or pasted, and puts the server's chip for it in the list; the chip's hidden input sends it with the
 * message. Its "+" opens a menu: attach files, then the chat's switches, each ticked while it is on, the library first
 * and then the connectors, which a new chat's draft sends with its first message and a conversation's posts at once
 * (app/composer-menus.js). Right of the "+", with more than one entry of MODELS, the model picker names the entry the
 * next message goes out on (`ModelMenu`). On a draft it also says which project the chat starts in. With dictation, a
 * mic left of Send records what the person says and puts its text in the composer (`Dictation`).
 */
export function Composer({
	post,
	abort,
	project,
	autofocus,
	dictation,
	...menus
}: Menus & {
	post: string;
	abort?: string;
	/** The project a new chat's draft starts in. */
	project?: { id: number; title: string };
	/**
	 * Focus on load: the composer is the next action, on the draft and on a reopened thread. iOS still needs a tap before
	 * it raises the keyboard.
	 */
	autofocus?: boolean;
	/** Whether TRANSCRIPTION is set: the mic shows, where the browser can record (app/dictation.js). */
	dictation?: boolean;
}) {
	const { language } = menus;
	return (
		<div id="composer-block" class="w-full">
			<form id="composer" class="composer" hx-post={post} hx-swap="none" data-refusal="">
				<input type="hidden" name="requestId" />
				{project !== undefined && (
					<>
						<input type="hidden" name="project" value={String(project.id)} />
						<p class="composer-project">
							<FolderIcon />
							<span class="truncate">{t(language, "inProject", { project: project.title })}</span>
						</p>
					</>
				)}
				<ul id="composer-files" class="composer-files" />
				<textarea
					class="composer-input"
					name="text"
					rows={1}
					aria-label={t(language, "messageLabel")}
					placeholder={t(language, "messagePlaceholder")}
					autofocus={autofocus ? true : undefined}
				/>
				<div class="composer-controls">
					{/* Attach sits at the start, away from Send, so a thumb aiming for one never hits the other. */}
					<LivePart part="composer" id="composer-lead" class="composer-lead">
						<ComposerMenus {...menus} />
					</LivePart>
					<div class="composer-actions">
						{/* Outside the live part on purpose: a button replaced 10 times a second is hard to tap on a phone. */}
						{abort !== undefined && (
							<button
								class="btn stop-button"
								data-variant="outline"
								type="button"
								aria-label={t(language, "stop")}
								hx-post={abort}
								hx-swap="none"
							>
								<StopIcon />
							</button>
						)}
						{dictation && <Dictation language={language} />}
						{/* A spinner in place of the arrow while the message is on its way (app.css). */}
						<button class="btn composer-send" type="submit" aria-label={t(language, "send")} data-send disabled>
							<ArrowUpIcon />
							<span class="send-spinner">
								<LoaderIcon />
							</span>
						</button>
					</div>
				</div>
			</form>
			<UploadTemplate language={language} />
			<PendingMessageTemplate />
			{/* The reason is app/composer.js's to fill: the server's words, or what the page knows. */}
			<p class="send-error mt-2 px-4 text-sm text-destructive" role="status">
				{t(language, "sendError")} <span data-send-reason />
			</p>
			<p class="offline-notice mt-2 px-4 text-sm text-muted-foreground" role="status">
				{t(language, "offlineNotice")}
			</p>
			{dictation && (
				// What dictation says, which app/dictation.js shows and says through the page's live region: not one itself.
				<p
					class="dictate-status mt-2 px-4 text-sm"
					hidden
					data-denied={t(language, "dictateDenied")}
					data-no-microphone={t(language, "dictateNoMicrophone")}
					data-microphone-failed={t(language, "dictateMicrophoneFailed")}
					data-at-limit={t(language, "dictateAtLimit")}
					data-nothing-heard={t(language, "dictateNothingHeard")}
					data-failed={t(language, "dictateFailed")}
				/>
			)}
		</div>
	);
}

/**
 * The composer's "+" menu and its model picker. What they offer changes elsewhere too, a connector set up or a switch
 * flipped on another device: the page's stream sends them again (`composer`).
 */
export function ComposerMenus({ library, connectors, model, language }: Menus) {
	// The chat's switches, the library's first: each a menu item, and on a draft a hidden field its first message
	// carries.
	const switches: { name: string; on: boolean; post?: string; icon: Child; label: string }[] = [
		...(library === undefined
			? []
			: [{ name: "library", ...library, icon: <FileTextIcon />, label: t(language, "useLibrary") }]),
		...(connectors?.switches ?? []).map(({ connector, on }) => ({
			name: `connector-${connector.id}`,
			on,
			post: connectors?.post === undefined ? undefined : `${connectors.post}/${connector.id}`,
			icon: <ConnectorIcon id={connector.id} builtIn={connector.builtIn} />,
			label: connectorCopy(language, connector).label,
		})),
	];
	const picking = model !== undefined && model.picker.options.length > 1 ? model : undefined;
	return (
		<>
			{switches
				.filter((item) => item.post === undefined)
				.map((item) => (
					// Sent only once the person flips it (app/composer-menus.js): until then, the new chat follows Settings.
					<input type="hidden" name={item.name} value={item.on ? "on" : "off"} disabled />
				))}
			{picking !== undefined && picking.post === undefined && (
				// Sent only once the person picks (app/composer-menus.js): until then, the new chat follows `default`.
				<input type="hidden" name="model" value={picking.picker.current} disabled />
			)}
			{/* No name: the picked files are uploaded one by one, never sent with the form. */}
			<input id="composer-file-input" type="file" multiple hidden />
			{/* One menu for what a message can bring and the chat's switches, so another switch has its place. */}
			<div class="dropdown-menu composer-menu">
				<button
					class="btn composer-attach"
					data-variant="ghost"
					type="button"
					id="composer-menu-trigger"
					aria-haspopup="menu"
					aria-controls="composer-menu"
					aria-expanded="false"
					aria-label={t(language, "composerMenu")}
					data-tooltip={t(language, "composerMenu")}
					data-side="top"
					data-align="start"
				>
					<PlusIcon />
				</button>
				<div data-popover id="composer-menu-popover" aria-hidden="true" data-side="top" data-align="start">
					<div role="menu" id="composer-menu" aria-labelledby="composer-menu-trigger">
						<button type="button" role="menuitem" data-attach>
							<PaperclipIcon />
							{t(language, "attachFiles")}
						</button>
						{switches.length > 0 && (
							// biome-ignore lint/a11y/noRedundantRoles: Basecoat styles the menu's separator by its role.
							<hr role="separator" />
						)}
						{switches.map((item) => (
							<button
								type="button"
								role="menuitemcheckbox"
								aria-checked={item.on ? "true" : "false"}
								data-composer-switch={item.name}
								data-post={item.post}
							>
								{item.icon}
								<span class="flex-1">{item.label}</span>
								<span class="composer-switch-mark">
									<CheckIcon />
								</span>
							</button>
						))}
					</div>
				</div>
			</div>
			{picking !== undefined && <ModelMenu {...picking} language={language} />}
		</>
	);
}

/**
 * The composer's dictation (app/dictation.js): the mic, which records on a press. While it records, the mic keeps its
 * size and shows animated sound bars, a bin before it discards the recording, and a check takes Send's corner: the
 * check stops the recording and has it transcribed, as a second press on the mic does, and spins while the server
 * transcribes. All are buttons of their own, never the form's submit. Each state's label is the copy it takes, and the
 * text says it is listening, then transcribing, in the copy the mic carries.
 */
function Dictation({ language }: { language: Language }) {
	return (
		<>
			<button
				class="btn composer-dictate-cancel"
				data-variant="ghost"
				type="button"
				aria-label={t(language, "dictateCancel")}
				data-tooltip={t(language, "dictateCancel")}
				data-side="top"
				data-dictate-cancel
			>
				<TrashIcon />
			</button>
			<button
				class="btn composer-dictate"
				data-variant="ghost"
				type="button"
				aria-label={t(language, "dictate")}
				data-tooltip={t(language, "dictate")}
				data-side="top"
				data-dictate
				data-stop-label={t(language, "dictateStop")}
				data-listening-label={t(language, "dictateListening")}
				data-transcribing-label={t(language, "dictateTranscribing")}
			>
				<MicIcon />
				<span class="dictate-wave" aria-hidden="true">
					<span />
					<span />
					<span />
					<span />
				</span>
			</button>
			<button
				class="btn composer-dictate-done"
				type="button"
				aria-label={t(language, "dictateStop")}
				data-tooltip={t(language, "dictateStop")}
				data-side="top"
				data-dictate-done
			>
				<CheckIcon />
				<span class="dictate-spinner">
					<LoaderIcon />
				</span>
			</button>
		</>
	);
}

/**
 * The composer's model picker, right of its "+": a button that names the entry the next message goes out on, and a menu
 * of every entry, its model's name in the catalog under it, that one ticked. While the entry picked is no longer in
 * MODELS, `default` stands in for it, ticked, and the menu says so. A draft's pick goes in the hidden field its first
 * message carries, a conversation's posts at once (app/composer-menus.js). The names are the owner's words: text, never
 * markup.
 */
function ModelMenu({ picker, post, language }: { picker: ModelPicker; post?: string; language: Language }) {
	const { options, current, missing } = picker;
	return (
		<div class="dropdown-menu composer-model" data-post={post} data-label={t(language, "modelButton")}>
			<button
				class="btn composer-model-trigger"
				data-variant="ghost"
				type="button"
				id="composer-model-trigger"
				aria-haspopup="menu"
				aria-controls="composer-model-menu"
				aria-expanded="false"
				aria-label={t(language, "modelButton", { entry: current })}
				data-tooltip={t(language, "modelMenu")}
				data-side="top"
				data-align="start"
			>
				<span class="truncate" data-model-name>
					{current}
				</span>
				<ChevronDownIcon />
			</button>
			<div data-popover id="composer-model-popover" aria-hidden="true" data-side="top" data-align="start">
				{missing !== undefined && (
					<p id="composer-model-missing" class="composer-model-missing">
						{t(language, "modelMissing", { entry: missing })}
					</p>
				)}
				<div
					role="menu"
					id="composer-model-menu"
					aria-label={t(language, "modelMenu")}
					aria-describedby={missing === undefined ? undefined : "composer-model-missing"}
				>
					{options.map((option) => (
						<button
							type="button"
							role="menuitemradio"
							aria-checked={option.name === current ? "true" : "false"}
							data-model-option={option.name}
						>
							<span class="composer-model-option">
								<span class="truncate">{option.name}</span>
								<span class="truncate text-xs text-muted-foreground">{option.model}</span>
							</span>
							<span data-indicator>
								<CheckIcon />
							</span>
						</button>
					))}
				</div>
			</div>
		</div>
	);
}

/**
 * The line above a conversation's composer once it has cost its warning's amount (`warnAt`, which the owner sets), for
 * everyone who reads it: it has become expensive, and a new one costs less. It stops nothing and is not stored in the
 * transcript. Nothing below the amount, so its region, which the stream fills again (`spend`), takes no room.
 */
export function SpendWarning({ cost, language }: { cost?: ConversationCost; language: Language }) {
	if (cost === undefined || cost.spent < cost.warnAt) {
		return null;
	}
	return (
		<p class="spend-warning">
			<CircleDollarSignIcon />
			<span>{t(language, "spendWarning", { amount: moneyOf(cost.spent, language) })}</span>
		</p>
	);
}
