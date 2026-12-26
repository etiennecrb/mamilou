// The entry of MODELS a routine's runs answer with, as its card, its row and its form offer or name it.

import type { ModelPicker } from "../extensions/conversations/model-choice.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";

/** Whether `models` offer a choice: with a single entry, nothing shows one. */
export const several = (models: ModelPicker | undefined): models is ModelPicker => (models?.options.length ?? 0) > 1;

/**
 * The entry of MODELS a routine's runs answer with, as `models` resolve name `entry`: itself, or the default when
 * there is none or MODELS no longer has it (`missing`).
 */
export function routineEntry(models: ModelPicker, entry: string | undefined): { current: string; missing?: string } {
	if (entry === undefined || models.options.some((option) => option.name === entry)) {
		return { current: entry ?? models.current };
	}
	return { current: models.current, missing: entry };
}

/**
 * A menu of the entries of MODELS, `selected` selected, each posting the value `posted` gives its name: an empty value
 * changes nothing. `gone`, a name MODELS no longer has, comes first, said to be no longer offered.
 */
export function EntrySelect({
	id,
	models,
	selected,
	gone,
	posted,
	compact,
	language,
}: {
	id: string;
	models: ModelPicker;
	selected: string;
	gone?: string;
	posted: (name: string) => string;
	/** As high as the card's other choices. */
	compact?: boolean;
	language: Language;
}) {
	const names = [...(gone === undefined ? [] : [gone]), ...models.options.map((option) => option.name)];
	return (
		<select class={compact === true ? "select h-8 w-auto" : "select w-auto"} id={id} name="entry">
			{names.map((name) => (
				<option value={posted(name)} selected={name === selected}>
					{name === gone ? t(language, "routineModelGoneOption", { name }) : name}
				</option>
			))}
		</select>
	);
}
