// What the connectors' page, a server's review and Settings say of a connector: why something about it was refused, the
// mode a tool is on, and how each person connects one that is each person's.

import type { Mode } from "../extensions/approvals/approvals-needs.ts";
import type { CatalogProblem } from "../extensions/connectors/catalog-model.ts";
import type { PersonalWays } from "../extensions/connectors/connector-model.ts";
import { type MessageKey, t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";

/** What the page says of a refusal. */
const PROBLEMS: Record<CatalogProblem, MessageKey> = {
	notAddress: "catalogNotAddress",
	notHttps: "catalogNotHttps",
	notPublic: "catalogNotPublic",
	noLabel: "catalogNoLabel",
	noSentence: "catalogNoSentence",
	badHeader: "catalogBadHeader",
	badKey: "catalogBadKey",
	noConnectorKey: "catalogNoConnectorKey",
	unreachable: "catalogUnreachable",
	tooLarge: "catalogTooLarge",
	noTools: "catalogNoTools",
	gone: "catalogGone",
	noAppUrl: "catalogNoAppUrl",
	notConnected: "catalogNotConnected",
	notSignedIn: "catalogNotSignedIn",
	notRegistered: "catalogNotRegistered",
	refused: "catalogRefused",
	signInRefused: "catalogSignInRefused",
	keyRefused: "catalogKeyRefused",
	keyHeld: "catalogKeyHeld",
};

/** Refusal `problem` as the page says it. */
export function problemText(language: Language, problem: CatalogProblem): string {
	return t(language, PROBLEMS[problem]);
}

const MODE_LABELS: Record<Mode, MessageKey> = {
	always: "modeAlways",
	auto: "modeAuto",
	ask: "modeAsk",
	never: "modeNever",
};

/** Mode `mode` as the connectors' page and Settings name it. */
export function modeText(language: Language, mode: Mode): string {
	return t(language, MODE_LABELS[mode]);
}

/** How each person connects a connector that is each person's, in a sentence: their sign-in, their key, or either. */
export function waysText(language: Language, personal: PersonalWays): string {
	const key = personal.key;
	if (key === undefined) {
		return t(language, "catalogSignsIn");
	}
	// The header as the server reads it, the key itself left out.
	const header = `${key.header}: ${key.prefix === undefined ? "" : `${key.prefix} `}…`;
	return t(language, personal.signIn ? "catalogSignsInOrKey" : "catalogTypesKey", { header });
}
