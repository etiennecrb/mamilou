// A server's review (`/connectors/reviews/:id`): what the app read of a connector the owner adds, or reads again, for
// them to confirm before anything of it is used (`catalog-reviews.ts`).

import type { ReviewShown } from "../agent/connector-modes.ts";
import { takesAddress } from "../extensions/connectors/catalog-listing.ts";
import { type ReviewChanges, waitsForSignIn } from "../extensions/connectors/catalog-model.ts";
import { personalOf } from "../extensions/connectors/connector-model.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { waysText } from "./connector-words.ts";
import { ModeSelect } from "./connectors.tsx";
import { ErrorAlert } from "./form.tsx";

/** What changed at a reading of a server, a line each: the tools new, gone and changed, and its guidance. */
function ChangeLines({ changes, language }: { changes: ReviewChanges; language: Language }) {
	const listed = [
		["reviewAdded", changes.added],
		["reviewRemoved", changes.removed],
		["reviewChanged", changes.changed],
	] as const;
	const changed = [
		...listed.flatMap(([key, tools]) => (tools.length > 0 ? [t(language, key, { tools: tools.join(", ") })] : [])),
		...(changes.guidance ? [t(language, "reviewGuidanceChanged")] : []),
	];
	return (
		<ul class="break-words">
			{changed.length === 0 ? <li>{t(language, "reviewNoChange")}</li> : changed.map((line) => <li>{line}</li>)}
		</ul>
	);
}

/**
 * A server's review: its address, what changed since the last reading, what it says, the sentence to keep, and each
 * tool with a mode to confirm. Confirmed, the connector is stored as it was read; cancelled, nothing is.
 */
export function ReviewView({ review, language, error }: { review: ReviewShown; language: Language; error?: string }) {
	const post = `/connectors/reviews/${review.id}`;
	const changes = review.changes;
	const { personal } = personalOf(review);
	return (
		<form class="notes" id="connector-review" hx-post={post} data-note-form>
			<ErrorAlert error={error} />
			{/* Whose it is, as the owner chose when they added it, and how each person connects it. */}
			<p class="text-sm text-muted-foreground">
				{t(language, personal === undefined ? "reviewIntroFamily" : "reviewIntroPerson")}
			</p>
			{personal !== undefined && <p class="text-xs text-muted-foreground">{waysText(language, personal)}</p>}
			<p class="text-xs break-all text-muted-foreground">{t(language, "reviewAddress", { address: review.address })}</p>
			{changes !== undefined && (
				<div class="text-sm">
					<ChangeLines changes={changes} language={language} />
				</div>
			)}
			<section class="note-section" aria-labelledby="review-guidance">
				<h2 id="review-guidance" class="library-title">
					{t(language, "reviewGuidance")}
				</h2>
				{review.guidance === undefined ? (
					<p class="text-sm text-muted-foreground">{t(language, "reviewNoGuidance")}</p>
				) : (
					<pre class="connector-guidance">{review.guidance}</pre>
				)}
			</section>
			{review.again !== true && review.tidied !== undefined && (
				<fieldset class="note-section">
					<legend class="library-title">{t(language, "reviewSentence")}</legend>
					<label class="flex items-start gap-2 text-sm">
						<input class="input" type="radio" name="sentence" value="tidied" checked />
						{t(language, "reviewSentenceTidied", { sentence: review.tidied })}
					</label>
					<label class="flex items-start gap-2 text-sm">
						<input class="input" type="radio" name="sentence" value="yours" />
						{t(language, "reviewSentenceYours", { sentence: review.sentence })}
					</label>
				</fieldset>
			)}
			{/* One read as the owner waits for them to sign in: its tools show once they did. */}
			{waitsForSignIn(review) ? (
				<section class="note-section" aria-labelledby="review-tools">
					<h2 id="review-tools" class="library-title">
						{t(language, "reviewTools")}
					</h2>
					<p class="text-sm text-muted-foreground">{t(language, "reviewSignInHint")}</p>
				</section>
			) : (
				<ReviewTools review={review} language={language} />
			)}
			<div class="flex flex-wrap gap-2">
				{waitsForSignIn(review) ? (
					<button class="btn" data-size="sm" type="button" hx-post={`${post}/sign-in`}>
						{t(language, "reviewSignIn")}
					</button>
				) : (
					<button class="btn" data-size="sm" type="submit">
						{t(language, "confirm")}
					</button>
				)}
				<button class="btn" data-variant="outline" data-size="sm" type="button" hx-post={`${post}/cancel`}>
					{t(language, "cancel")}
				</button>
			</div>
		</form>
	);
}

/** A review's tools, each with a mode to confirm. */
function ReviewTools({ review, language }: { review: ReviewShown; language: Language }) {
	return (
		<section class="note-section" aria-labelledby="review-tools">
			<h2 id="review-tools" class="library-title">
				{t(language, "reviewTools")}
			</h2>
			<p class="text-xs text-muted-foreground">{t(language, "reviewModesHint")}</p>
			<ul class="connector-tools">
				{review.tools.map((tool) => {
					const label = tool.title ?? tool.name;
					return (
						<li class="connector-tool">
							<div class="flex min-w-0 flex-1 flex-col gap-1">
								<span class="text-sm font-medium">{label}</span>
								<code class="text-xs break-all text-muted-foreground">{tool.name}</code>
								<p class="text-xs whitespace-pre-line text-muted-foreground">{tool.description}</p>
								{takesAddress(tool.inputSchema) && (
									<p class="text-xs text-muted-foreground">{t(language, "reviewAddressTool")}</p>
								)}
							</div>
							<ModeSelect
								tool={tool.name}
								field={`mode:${tool.name}`}
								mode={tool.mode}
								label={label}
								language={language}
							/>
						</li>
					);
				})}
			</ul>
		</section>
	);
}
