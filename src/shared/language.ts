// The languages the assistant and its pages speak, and what is written the same way in each place: a locale, a month.

export const LANGUAGES = ["en", "fr"] as const;
export type Language = (typeof LANGUAGES)[number];

/** Each language's name in English, as a request to the model names the language it is to write in. */
export const LANGUAGE_NAMES: Record<Language, string> = { en: "English", fr: "French" };

export function isLanguage(value: string | undefined): value is Language {
	return (LANGUAGES as readonly (string | undefined)[]).includes(value);
}

/** The preferred supported language in an Accept-Language header, falling back to English. */
export function preferredLanguage(header: string | undefined): Language {
	let preferred: Language | undefined;
	let bestQuality = 0;
	for (const part of (header ?? "").split(",")) {
		const [tagPart, ...params] = part.split(";");
		const tag = tagPart?.trim().toLowerCase() ?? "";
		const language = LANGUAGES.find((code) => tag === code || tag.startsWith(`${code}-`));
		if (language === undefined) {
			continue;
		}
		const quality = params
			.map((param) => param.trim())
			.find((param) => param.startsWith("q="))
			?.slice(2);
		const score = quality === undefined ? 1 : Number(quality);
		if (Number.isFinite(score) && score > bestQuality) {
			preferred = language;
			bestQuality = score;
		}
	}
	return preferred ?? "en";
}

/** The locale dates and numbers are written in: French, or English with the day before the month. */
export function locale(language: Language): string {
	return language === "fr" ? "fr-FR" : "en-GB";
}

/**
 * A month, `YYYY-MM`, named in `language` as a sentence names it: "December", "décembre"; "December 2026" with its
 * year. The interface and the owner's budget alerts name months alike.
 */
export function monthName(month: string, language: Language, options: { year?: boolean } = {}): string {
	return new Intl.DateTimeFormat(locale(language), {
		month: "long",
		year: options.year === true ? "numeric" : undefined,
		timeZone: "UTC",
	}).format(new Date(`${month}-01T00:00:00Z`));
}
