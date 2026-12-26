// What the conversations write in a transcript themselves, in English, whoever reads it: the notices of a limit, which
// the page words again in its reader's language under the same names (`i18n.ts`).

export const noticeTexts = {
	noticeCapped: "This month's limit is reached, so this wasn't sent. Ask the administrator for more.",
	noticeCappedOwner: "This month's limit is reached, so this wasn't sent. You can raise it on the usage page.",
	noticeCeiling:
		"This conversation has reached its spending limit, so this wasn't sent. Start a new conversation to go on.",
	noticeCeilingOwner:
		"This conversation has reached its spending limit, so this wasn't sent. Start a new conversation, or raise the limit on the usage page.",
	noticeCeilingStopped: "Stopped: this conversation has reached its spending limit. Start a new conversation to go on.",
	noticeCeilingStoppedOwner:
		"Stopped: this conversation has reached its spending limit. Start a new conversation, or raise the limit on the usage page.",
} as const;

/** The name of a limit's notice. */
export type NoticeCode = keyof typeof noticeTexts;
