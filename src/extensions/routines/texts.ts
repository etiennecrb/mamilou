// What the routines write themselves, in each language: a run's notification, when the run left no line of its own.

import type { Language } from "../../shared/language.ts";

type Texts = {
	failed: string;
	/** Kept from the model by a monthly cap, the family's or a person's. */
	capped: string;
	/** Stopped at its conversation's ceiling. */
	ceiling: string;
	/** It waits on a card. */
	waiting: string;
	answered: string;
};

export const texts: Record<Language, Texts> = {
	en: {
		failed: "The scheduled task failed.",
		capped: "The scheduled task didn't run: this month's limit is reached.",
		ceiling: "The scheduled task stopped: its conversation reached its spending limit.",
		waiting: "Waiting for your answer",
		answered: "Your answer is ready.",
	},
	fr: {
		failed: "La tâche programmée a échoué.",
		capped: "La tâche programmée n’a pas été lancée : la limite de ce mois est atteinte.",
		ceiling: "La tâche programmée s’est arrêtée : sa conversation a atteint sa limite de dépense.",
		waiting: "Attend ta réponse",
		answered: "Ta réponse est prête.",
	},
};
