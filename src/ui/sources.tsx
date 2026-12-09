// The web pages the web tools brought back: the panel lists a conversation's, and each answer that used the web its
// own turn's, under its text (`chat.tsx`), where a phone, whose panel is a sheet, shows them without opening it.
//
// The model marks a sentence with the page it rests on, a link whose text is a number (`tools.ts`). The app draws a
// mark only for a page the turn's web tools did return, numbered by the app in the order the answer first cites each,
// which the chips under the answer show too: a page the model made up or misremembered stays a plain link.

import { addressKey, WEB_FETCH_TOOL, type WebSource, webSourcesOf } from "../agent/web.ts";
import { type Language, t } from "../i18n.ts";
import { GlobeIcon } from "./icons.tsx";

/** How many pages an answer's chips show before the rest fold under "+N more". */
const ANSWER_SOURCES_SHOWN = 4;

/** The site a page is on, as people name it: its host without `www.`. */
function siteOf(source: WebSource): string {
	return new URL(source.url).hostname.replace(/^www\./, "");
}

/** The http and https addresses a text names, its links' and bare ones, in order, without a sentence's last stop. */
function addressesIn(text: string): string[] {
	return [...text.matchAll(/https?:\/\/[^\s<>()[\]"']+/g)].map((match) => match[0].replace(/[.,;:!?]+$/, ""));
}

/** The addresses of a text's marks, in order: its Markdown links whose text is a number, such as `[1](https://…)`. */
function marksIn(text: string): string[] {
	return [...text.matchAll(/\[\s*\d{1,3}\s*\]\(\s*<?(https?:\/\/[^\s<>)]+)>?\s*\)/g)].flatMap((match) =>
		match[1] === undefined ? [] : [match[1]],
	);
}

/** Whether a link's text is a mark's: a number, which the app replaces with its own. */
export function isMarkText(text: string): boolean {
	return /^\s*\d{1,3}\s*$/.test(text);
}

/** A web tool's call in a turn, with the text of its result. */
type WebCall = { name: string; result: string };

/**
 * A turn's pages: those its web tools brought back, in the order the list under its answer shows them, and the number
 * of each page a mark cites, by its address (`addressKey`).
 */
export type TurnPages = { sources: WebSource[]; marks: ReadonlyMap<string, number> };

/**
 * The pages a turn's web tools brought back, each once: those its answer marks, in the order it first cites each and
 * numbered so; then those it links to otherwise, in its order; then those read whole; then the rest its searches found.
 */
export function turnPages(answer: string, calls: readonly WebCall[]): TurnPages {
	const found = new Map<string, { source: WebSource; rank: number; order: number }>();
	for (const call of calls) {
		const rank = call.name === WEB_FETCH_TOOL ? 2 : 3;
		for (const source of webSourcesOf(call.result)) {
			const key = addressKey(source.url);
			if (key === undefined) {
				continue;
			}
			const known = found.get(key);
			if (known === undefined) {
				found.set(key, { source, rank, order: found.size });
			} else {
				known.rank = Math.min(known.rank, rank);
				known.source = known.source.title === "" ? source : known.source;
			}
		}
	}
	const marks = new Map<string, number>();
	for (const address of marksIn(answer)) {
		const key = addressKey(address) ?? "";
		const known = found.get(key);
		if (known !== undefined && !marks.has(key)) {
			marks.set(key, marks.size + 1);
			known.rank = 0;
			known.order = marks.size;
		}
	}
	let linked = 0;
	for (const address of addressesIn(answer)) {
		const known = found.get(addressKey(address) ?? "");
		if (known !== undefined && known.rank > 1) {
			known.rank = 1;
			known.order = linked++;
		}
	}
	const sources = [...found.values()].sort((a, b) => a.rank - b.rank || a.order - b.order).map((page) => page.source);
	return { sources, marks };
}

/** A page the web tools listed, opening in a new tab: its title, and the site it is on. */
export function SourceRow({ source }: { source: WebSource }) {
	const site = siteOf(source);
	return (
		<li>
			<a class="panel-item" href={source.url} target="_blank" rel="noopener noreferrer">
				<span class="panel-item-icon">
					<GlobeIcon />
				</span>
				<span class="panel-item-name">{source.title || site}</span>
				<span class="panel-item-meta">{site}</span>
			</a>
		</li>
	);
}

/**
 * Under an answer whose turn used the web: a row of chips, one per page, those the answer marks first with their
 * numbers, each opening its page in a new tab. Past the first few and those it marks, the rest fold under "+N more",
 * which only hides them: they stay in the row, so opening it puts them after the others. `id`, its turn's first web
 * call, keeps the fold as the reader left it when the transcript is morphed. A mark in the text lights its chip, the
 * one with its number in its turn, while it is hovered or focused (`public/app/transcript.js`).
 */
export function AnswerSources({ id, pages, language }: { id: string; pages: TurnPages; language: Language }) {
	const { sources, marks } = pages;
	if (sources.length === 0) {
		return null;
	}
	// A page a mark cites is always shown, so the mark has a chip to light.
	const shown = Math.max(ANSWER_SOURCES_SHOWN, marks.size);
	const more = sources.length - shown;
	return (
		<ul id={`sources-${id}`} class="answer-sources" aria-label={t(language, "sources")}>
			{sources.map((source, index) => (
				<SourceChip source={source} mark={marks.get(addressKey(source.url) ?? "")} folded={index >= shown} />
			))}
			{more > 0 && (
				<li class="answer-sources-fold">
					<details id={`sources-${id}-more`}>
						<summary class="source-chip">{t(language, "otherSources", { count: more })}</summary>
					</details>
				</li>
			)}
		</ul>
	);
}

/** A page under an answer: its mark's number (a globe for a page it does not mark), its site, then its title. */
function SourceChip({ source, mark, folded }: { source: WebSource; mark?: number; folded: boolean }) {
	const site = siteOf(source);
	return (
		<li data-folded={folded || undefined}>
			<a class="source-chip" href={source.url} target="_blank" rel="noopener noreferrer" data-mark={mark}>
				{mark === undefined ? <GlobeIcon /> : <span class="source-mark">{mark}</span>}
				<span class="source-chip-site">{site}</span>
				{source.title !== "" && <span class="source-chip-title">{source.title}</span>}
			</a>
		</li>
	);
}
