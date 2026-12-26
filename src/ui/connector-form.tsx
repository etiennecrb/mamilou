// The form the owner adds a connector with, and the fields of it that a connector's card on their page edits too.

import {
	CLIENT_MAX,
	CONNECTOR_LABEL_MAX,
	CONNECTOR_SENTENCE_MAX,
	KEY_HEADER_MAX,
	KEY_MAX,
	KEY_PREFIX_MAX,
} from "../extensions/connectors/catalog-model.ts";
import { t } from "../i18n.ts";
import { ADDRESS_MAX } from "../shared/address.ts";
import type { Language } from "../shared/language.ts";
import { ErrorAlert, Field } from "./form.tsx";

/** A connector's name and sentence, as the owner writes them. */
export function WordsFields({
	id,
	label,
	sentence,
	language,
}: {
	id: string;
	label?: string;
	sentence?: string;
	language: Language;
}) {
	return (
		<>
			<Field id={`${id}-label`} label={t(language, "catalogName")}>
				<input
					class="input"
					id={`${id}-label`}
					name="label"
					value={label}
					required
					maxlength={CONNECTOR_LABEL_MAX}
					autocomplete="off"
				/>
			</Field>
			<Field id={`${id}-sentence`} label={t(language, "catalogSentence")} hint={t(language, "catalogSentenceHint")}>
				<textarea
					class="textarea"
					id={`${id}-sentence`}
					name="sentence"
					rows={2}
					required
					maxlength={CONNECTOR_SENTENCE_MAX}
				>
					{sentence}
				</textarea>
			</Field>
		</>
	);
}

/** A key's header and value. */
export function KeyFields({
	id,
	header,
	required,
	language,
}: {
	id: string;
	header?: string;
	required?: boolean;
	language: Language;
}) {
	return (
		<>
			<Field id={`${id}-header`} label={t(language, "catalogHeader")} hint={t(language, "catalogHeaderHint")}>
				<input
					class="input"
					id={`${id}-header`}
					name="header"
					value={header}
					placeholder="x-api-key"
					required={required}
					maxlength={KEY_HEADER_MAX}
					autocomplete="off"
				/>
			</Field>
			<Field id={`${id}-key-value`} label={t(language, "catalogKey")}>
				<input
					class="input"
					id={`${id}-key-value`}
					name="key"
					type="password"
					required={required}
					maxlength={KEY_MAX}
					autocomplete="off"
				/>
			</Field>
		</>
	);
}

/** A way each person connects a connector, a box to tick with what it means under it. */
function WayBox({
	id,
	name,
	label,
	hint,
	checked,
}: {
	id: string;
	name: string;
	label: string;
	hint: string;
	checked?: boolean;
}) {
	return (
		<label class="flex items-start gap-2 text-sm" for={id}>
			<input class="input" id={id} type="checkbox" name={name} value="on" checked={checked} />
			<span class="flex min-w-0 flex-col">
				{label}
				<span class="text-xs text-muted-foreground">{hint}</span>
			</span>
		</label>
	);
}

/**
 * Whose a new connector is, and the fields of each choice: the family's key, or how each person connects it, their own
 * sign-in with the client the owner typed for a server that registers none, their own key in the header and after the
 * word the owner names, with the owner's own key, or both. The fields of a choice not made are hidden by the page's
 * styles (`connector-add`), with no script, and still post: the server reads only those of the choice made.
 */
function WhoseFields({ id, values, language }: { id: string; values?: AddValues; language: Language }) {
	const person = values?.person === true;
	return (
		<>
			<fieldset class="choice-chips">
				<legend class="choice-chips-label">{t(language, "catalogWhose")}</legend>
				<label>
					<input type="radio" name="whose" value="family" checked={!person} />
					{t(language, "catalogFamilys")}
				</label>
				<label>
					<input type="radio" name="whose" value="person" checked={person} />
					{t(language, "catalogPersons")}
				</label>
			</fieldset>
			<div class="connector-choice connector-family">
				<p class="text-xs text-muted-foreground">{t(language, "catalogFamilysHint")}</p>
				<KeyFields id={id} header={values?.header} language={language} />
			</div>
			<div class="connector-choice connector-person">
				<p class="text-xs text-muted-foreground">{t(language, "catalogPersonsHint")}</p>
				<WayBox
					id={`${id}-sign-in`}
					name="signIn"
					label={t(language, "catalogSignIn")}
					hint={t(language, "catalogSignInHint")}
					checked={values?.signIn}
				/>
				<div class="connector-choice connector-sign-in">
					<Field id={`${id}-client-id`} label={t(language, "catalogClientId")} hint={t(language, "catalogClientHint")}>
						<input
							class="input"
							id={`${id}-client-id`}
							name="clientId"
							value={values?.clientId}
							maxlength={CLIENT_MAX}
							autocomplete="off"
						/>
					</Field>
					<Field id={`${id}-client-secret`} label={t(language, "catalogClientSecret")}>
						<input
							class="input"
							id={`${id}-client-secret`}
							name="clientSecret"
							type="password"
							maxlength={CLIENT_MAX}
							autocomplete="off"
						/>
					</Field>
				</div>
				<WayBox
					id={`${id}-personal-key`}
					name="personalKey"
					label={t(language, "catalogPersonalKey")}
					hint={t(language, "catalogPersonalKeyHint")}
					checked={values?.personalKey}
				/>
				<div class="connector-choice connector-key">
					<Field
						id={`${id}-key-header`}
						label={t(language, "catalogHeader")}
						hint={t(language, "catalogKeyHeaderHint")}
					>
						<input
							class="input"
							id={`${id}-key-header`}
							name="keyHeader"
							value={values?.keyHeader}
							placeholder="Authorization"
							maxlength={KEY_HEADER_MAX}
							autocomplete="off"
						/>
					</Field>
					<Field id={`${id}-prefix`} label={t(language, "catalogPrefix")} hint={t(language, "catalogPrefixHint")}>
						<input
							class="input"
							id={`${id}-prefix`}
							name="prefix"
							value={values?.prefix}
							placeholder="Bearer"
							maxlength={KEY_PREFIX_MAX}
							autocomplete="off"
						/>
					</Field>
					<Field id={`${id}-own-key`} label={t(language, "catalogOwnKey")} hint={t(language, "catalogOwnKeyHint")}>
						<input
							class="input"
							id={`${id}-own-key`}
							name="ownKey"
							type="password"
							maxlength={KEY_MAX}
							autocomplete="off"
						/>
					</Field>
				</div>
			</div>
		</>
	);
}

/**
 * What the owner typed in the form to add a connector, to show it again when it was refused: never a key or a secret.
 * `person` when it is each person's, with the ways they connect it and where their key goes.
 */
export type AddValues = {
	label?: string;
	sentence?: string;
	address?: string;
	header?: string;
	person?: boolean;
	signIn?: boolean;
	personalKey?: boolean;
	keyHeader?: string;
	prefix?: string;
	clientId?: string;
};

/** The form that adds a connector: it reads the server, then the review opens. */
export function AddForm({
	sealing,
	values,
	error,
	language,
}: {
	sealing: boolean;
	values?: AddValues;
	error?: string;
	language: Language;
}) {
	const id = "connector-add";
	return (
		<form
			class="form connector-add grid gap-3"
			id={id}
			data-live-form
			hx-post="/connectors"
			hx-disabled-elt="find button"
		>
			<ErrorAlert error={error} />
			<WordsFields id={id} label={values?.label} sentence={values?.sentence} language={language} />
			<Field id={`${id}-address`} label={t(language, "catalogAddress")} hint={t(language, "catalogAddressHint")}>
				<input
					class="input"
					id={`${id}-address`}
					name="address"
					type="url"
					value={values?.address}
					placeholder="https://"
					required
					maxlength={ADDRESS_MAX}
					autocomplete="off"
				/>
			</Field>
			{/* Without CONNECTOR_KEY, no key can be typed: one that takes none is the family's. */}
			{sealing && <WhoseFields id={id} values={values} language={language} />}
			<div>
				<button class="btn" data-size="sm" type="submit">
					<span class="connector-reading">{t(language, "catalogReading")}</span>
					<span class="connector-read">{t(language, "catalogRead")}</span>
				</button>
			</div>
		</form>
	);
}
