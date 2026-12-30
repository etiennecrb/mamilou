// What a page says of a model's answer that failed: in its turn, on the line of a new try, on a scheduled run's.

import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";
import { modelErrorOf } from "../shared/model-error.ts";

/**
 * What the clients write themselves when no answer came, or when it was cut short: how their sentences start, or a
 * network's code, for a provider's own may well say that a trial timed out.
 */
const UNANSWERED =
	/^(?:connection (?:error|refused|lost|closed|reset)|request timed out|fetch failed|network ?error|socket hang up|other side closed|terminated$|websocket |(?:[\w .-]{1,40} )?(?:response headers timed out|stream ended (?:without|before)))|\b(?:ECONN\w+|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE)\b/i;
/** What they write when the model stopped by itself, with the provider's word for why. */
const STOPPED = /^Provider (?:stopped with|finish_reason): (.+)$/;

/**
 * Why a model's answer failed, from the text its provider's client left: the provider's own words when it gave some,
 * as they tell the owner what to do, a key to renew or a credit to add, with its status; or else a sentence of ours.
 */
export function modelErrorText(language: Language, error: string | undefined): string {
	const { status, words } = modelErrorOf(error ?? "");
	if (status === undefined && words !== undefined && UNANSWERED.test(words)) {
		return t(language, "modelUnanswered");
	}
	const stopped = STOPPED.exec(words ?? "")?.[1];
	if (stopped !== undefined) {
		return t(language, "modelStopped", { reason: stopped });
	}
	if (words === undefined) {
		return status === undefined ? t(language, "unknownError") : t(language, "modelFailed", { status: String(status) });
	}
	return status === undefined ? words : `${words.replace(/[\s.:]+$/, "")} (${status})`;
}
