// Why a change cannot be made, for the two who may have asked for it: a model, which reads words in English, and a
// person on a page, who reads their own language.

/** What the sentence of a refusal quotes, or counts. */
export type RefusalValues = Readonly<Record<string, string | number>>;

/**
 * A change that cannot be made. Its message says why in words the model reads as they are. `problem` names why, and the
 * page words it in its reader's language under the same name (`i18n.ts`), with `values` in it: one without a name is a
 * mistake no button or form of a page makes.
 */
export class Refusal<Problem extends string> extends Error {
	constructor(
		message: string,
		readonly problem?: Problem,
		readonly values?: RefusalValues,
	) {
		super(message);
	}
}
