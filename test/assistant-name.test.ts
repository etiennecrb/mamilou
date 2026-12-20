// The assistant's name: the family's (ASSISTANT_NAME), said by the interface's copy, the installed app, her prompt and
// the skill that explains the app, and never written in any of them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { assistantExtension } from "../src/agent/tools.ts";
import { assistantName, setAssistantName, t } from "../src/i18n.ts";
import { manifestBody } from "../src/server/manifest.ts";

/** Runs `check` with the assistant named `name`, then gives her the default back. */
async function named(name: string, check: () => Promise<void> | void) {
	const before = assistantName();
	setAssistantName(name);
	try {
		await check();
	} finally {
		setAssistantName(before);
	}
}

/** The assistant extension's sections, rendered for a conversation with no connector. */
async function prompt(): Promise<string> {
	const sections = assistantExtension({ timeZone: "UTC", computer: false }).sections ?? [];
	const input = { agent: { extensions: [], tools: [] } } as never;
	const parts = await Promise.all(sections.map((part) => part.render(input, {} as never)));
	return parts.map(String).join("\n\n");
}

test("she is Mamilou until the family names her, in the copy of both languages, the manifest and her prompt", async () => {
	assert.equal(t("en", "messagePlaceholder"), "Message Mamilou");
	assert.equal(t("fr", "messagePlaceholder"), "Écrire à Mamilou");
	assert.equal(manifestBody("v", "en").name, "Mamilou");
	const text = await prompt();
	assert.match(text, /^You are Mamilou\./);
	assert.doesNotMatch(text, /The software is Mamilou/, "no need to say it twice");
});

test("the family's name for her is said everywhere hers is, and the software keeps its own", async () => {
	await named("Claudine", async () => {
		assert.equal(t("en", "messagePlaceholder"), "Message Claudine");
		assert.equal(t("fr", "appsHide"), "Masquer pour Claudine");
		assert.equal(t("en", "calendarCreateTitleMany", { count: 2 }), "Claudine wants to add 2 events to the calendar");
		const manifest = manifestBody("v", "fr");
		assert.equal(manifest.name, "Claudine");
		assert.equal(manifest.short_name, "Claudine");
		const text = await prompt();
		assert.match(text, /^You are Claudine\./);
		assert.match(text, /When someone talks about Claudine, they mean you and this app\./);
		assert.match(text, /The software is Mamilou, an open-source family assistant/);
		assert.doesNotMatch(text, /You are Mamilou/);
	});
});

test("a value given for {assistant} wins over her name, and text that only looks like a placeholder stays as it is", async () => {
	await named("Claudine", () => {
		assert.equal(t("en", "messagePlaceholder", { assistant: "someone" }), "Message someone");
		// The note's title is the person's text, substituted once: its braces are never read again.
		const asked = t("en", "shareNoteQuestion", { title: "{assistant}" });
		assert.match(asked, /^Give “\{assistant\}” to the family\?/);
		assert.match(asked, /and Claudine will keep it/);
	});
});
