// What the notifications say of themselves: the test one a person sends to their own device. Every other text comes from
// whoever tells them something.

import type { Language } from "../../shared/language.ts";

type Texts = {
	testTitle: string;
	/** `assistant` is what the family calls the assistant. */
	testBody: (assistant: string) => string;
};

export const TEXTS: Record<Language, Texts> = {
	en: {
		testTitle: "Notifications are on",
		testBody: (assistant) => `You'll see ${assistant}'s answers here when you're elsewhere.`,
	},
	fr: {
		testTitle: "Notifications activées",
		testBody: (assistant) => `Tu verras ici les réponses de ${assistant} quand tu es ailleurs.`,
	},
};
