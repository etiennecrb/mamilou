// The language an answer is read aloud in: guessed from its Markdown, since a conversation stores none.
import assert from "node:assert/strict";
import { test } from "node:test";
import { spokenLanguage } from "../src/ui/spoken-language.ts";

test("an answer is read in the language its words are in, whatever the page's", () => {
	assert.equal(spokenLanguage("The train leaves at noon, and you can buy the tickets online.", "fr"), "en");
	assert.equal(spokenLanguage("Le train part à midi, et tu peux acheter les billets en ligne.", "en"), "fr");
	// Accents alone tell French, as in a list of dishes.
	assert.equal(spokenLanguage("- Crème brûlée\n- Gâteau à l’orange", "en"), "fr");
	assert.equal(spokenLanguage("**Oui**, merci !", "en"), "fr");
	assert.equal(spokenLanguage("Yes, thanks!", "fr"), "en");
	// French's elided words count, and a letter alone does not.
	assert.equal(spokenLanguage("C’est l'heure, qu'on y aille.", "en"), "fr");
	assert.equal(spokenLanguage("It is 22 °C.", "fr"), "en");
	assert.equal(spokenLanguage("Take vitamin D.", "en"), "en");
	assert.equal(spokenLanguage("Don't, it's John's.", "fr"), "en");
});

test("a short or mixed answer is read in the language most of its words are in, else the page's", () => {
	// Too short to tell.
	assert.equal(spokenLanguage("OK.", "fr"), "fr");
	assert.equal(spokenLanguage("42", "en"), "en");
	assert.equal(spokenLanguage("", "fr"), "fr");
	// Words of both languages ("a", "on", "plus", "pour") say nothing.
	assert.equal(spokenLanguage("Plus a on", "fr"), "fr");
	// A French word in an English answer, and English in a French one.
	assert.equal(spokenLanguage("The French word for cheese is *fromage*.", "fr"), "en");
	assert.equal(spokenLanguage("En anglais, « cheese » se dit comme ça et c’est tout.", "en"), "fr");
	// As much of each: the page's.
	assert.equal(spokenLanguage("the le", "fr"), "fr");
	assert.equal(spokenLanguage("the le", "en"), "en");
});

test("code, links' addresses and inline code do not count toward an answer's language", () => {
	const code =
		"Voici le script :\n\n```python\nfor the_item in the_list:\n    print(the_item, 'is', 'the', 'one')\n```";
	assert.equal(spokenLanguage(code, "en"), "fr");
	assert.equal(spokenLanguage("Run `if the file is there then do it`.", "fr"), "fr");
	assert.equal(spokenLanguage("[Météo](https://example.com/the/weather/is/for/you)", "en"), "fr");
	assert.equal(spokenLanguage("```\nthe and is are\n```", "fr"), "fr");
});
