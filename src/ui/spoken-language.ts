// Which language an answer is written in, for the voice that reads it aloud: a conversation stores none, and an answer
// may be in English on a French page, or the other way round.
import type { Language } from "../shared/language.ts";

// Common words of each language that are not also words of the other ("a", "on", "or", "me", "son", "plus", "pour",
// "comment" are both). Short answers count too: "Oui, merci." is French.
const WORDS: Record<Language, ReadonlySet<string>> = {
	en: new Set(
		"the and is are was were be been of to you your it its that this these those with for in at from not but have has had do does did can will would should could what which who when where how there their they we i my yes no thanks thank hello hi please if then so than just also about into".split(
			" ",
		),
	),
	fr: new Set(
		"le la les des et est un une du de que qui pour pas tu te toi ton ta tes vous votre je il elle ils elles nous sur dans avec ce cette ces sont au aux ne mais ou où oui non merci bonjour salut si alors aussi très bien donc comme être avoir fait peux veux".split(
			" ",
		),
	),
};

// A letter only French uses among the two: a word with one is French.
const ACCENTED = /[àâçéèêëîïôùûüœ]/;
// French drops the vowel of its short words before another: "c'est", "l'eau", "qu'il". A letter alone ("22 °C",
// "vitamin D") says nothing.
const ELIDED = /(?<!\p{L})(?:qu|[cdjlmnst])['’]\p{L}/giu;

/**
 * The language `markdown` is written in, English or French, from its common words and accents; `fallback`, the page's
 * language, when it says too little to tell (a short "OK", code alone) or as much of each.
 */
export function spokenLanguage(markdown: string, fallback: Language): Language {
	const prose = markdown
		.replace(/```[\s\S]*?(```|$)|~~~[\s\S]*?(~~~|$)/g, " ")
		.replace(/`[^`]*`/g, " ")
		.replace(/\]\([^)]*\)/g, "]")
		.replace(/https?:\/\/\S+/g, " ")
		.toLowerCase();
	let en = 0;
	let fr = prose.match(ELIDED)?.length ?? 0;
	for (const word of prose.split(/[^\p{L}]+/u)) {
		if (WORDS.en.has(word)) {
			en++;
		} else if (WORDS.fr.has(word) || ACCENTED.test(word)) {
			fr++;
		}
	}
	if (en === fr) {
		return fallback;
	}
	return en > fr ? "en" : "fr";
}
