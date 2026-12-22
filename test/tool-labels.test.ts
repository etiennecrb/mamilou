// Tool labels: the interface's own copy, the model's names for a new tool, and the id as a last resort.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	cleanLabel,
	generateToolLabels,
	humanizeToolName,
	needsToolLabel,
	parseToolLabels,
	toolId,
} from "../src/agent/tool-labels.ts";
import { toolLabel } from "../src/ui/tool-name.ts";

test("a tool the app ships with uses its own copy in both languages", () => {
	assert.equal(toolLabel("en", "current_time"), "Checking the time");
	assert.equal(toolLabel("fr", "current_time"), "Heure actuelle");
	assert.equal(toolLabel("fr", "mcp__exa__web_search_exa"), "Recherche sur le web");
	assert.equal(toolLabel("en", "mcp__exa__web_fetch_exa"), "Reading a page");
	assert.equal(toolLabel("en", "mcp__maps__search_places"), "Searching places");
	assert.equal(toolLabel("fr", "mcp__maps__lookup_weather"), "Consultation de la météo");
	assert.equal(toolLabel("fr", "mcp__maps__compute_routes"), "Calcul d’un itinéraire");
	assert.equal(toolLabel("en", "mcp__maps__resolve_maps_urls"), "Reading Google Maps links");
	assert.equal(toolLabel("en", "bash"), "Running a command");
	assert.equal(toolLabel("fr", "read"), "Lecture d’un fichier");
	assert.equal(toolLabel("en", "skill"), "Loading a skill");
	assert.equal(toolLabel("fr", "skill"), "Chargement d’une compétence");
	assert.equal(toolLabel("en", "tool_search"), "Looking for a connector’s tools");
	assert.equal(toolLabel("fr", "tool_search"), "Recherche des outils d’un connecteur");
	// Copy wins over a label the model wrote.
	assert.equal(
		toolLabel("en", "mcp__exa__web_search_exa", { mcp__exa__web_search_exa: { en: "Model label" } }),
		"Searching the web",
	);
});

test("a tool the copy does not name uses the model's label, then its id", () => {
	const labels = { mcp__foo__update_ticket: { en: "Updating a ticket", fr: "Mise à jour d’un ticket" } };
	assert.equal(toolLabel("en", "mcp__foo__update_ticket", labels), "Updating a ticket");
	assert.equal(toolLabel("fr", "mcp__foo__update_ticket", labels), "Mise à jour d’un ticket");
	// Before the model answers, and in a language it did not answer in, the id stands.
	assert.equal(toolLabel("en", "mcp__foo__update_ticket"), "foo · update_ticket");
	assert.equal(
		toolLabel("en", "mcp__foo__update_ticket", { mcp__foo__update_ticket: { fr: "Mise à jour" } }),
		"foo · update_ticket",
	);
});

test("only the tools without copy are sent to the model", () => {
	assert.equal(needsToolLabel("mcp__exa__web_search_exa"), false);
	assert.equal(needsToolLabel("mcp__maps__resolve_names"), false);
	assert.equal(needsToolLabel("mcp__exa__a_tool_exa_adds_later"), true);
});

test("a name is readable without a label", () => {
	assert.equal(humanizeToolName("mcp__exa__web_fetch_exa"), "exa · web_fetch_exa");
	assert.equal(humanizeToolName("current_time"), "current_time");
	assert.equal(toolId("mcp__exa__web_fetch_exa"), "web_fetch_exa");
	// A server's name has no "__", a tool's may.
	assert.equal(humanizeToolName("mcp__gh__issues__list"), "gh · issues__list");
	assert.equal(toolId("mcp__gh__issues__list"), "issues__list");
	assert.equal(toolId("current_time"), "current_time");
});

test("the model's answer becomes cleaned labels, one line each", () => {
	const text = [
		"Here you go:",
		"```json",
		JSON.stringify({
			mcp__foo__update_ticket: { en: "**Updating** a ticket.", fr: "Mise à jour d’un ticket." },
			mcp__foo__close_ticket: { en: "x".repeat(80), fr: "" },
			mcp__foo__not_asked: { en: "Not asked", fr: "Pas demandé" },
		}),
		"```",
	].join("\n");
	const labels = parseToolLabels(text, ["mcp__foo__update_ticket", "mcp__foo__close_ticket"]);
	assert.deepEqual(Object.keys(labels), ["mcp__foo__update_ticket", "mcp__foo__close_ticket"]);
	assert.deepEqual(labels.mcp__foo__update_ticket, { en: "Updating a ticket", fr: "Mise à jour d’un ticket" });
	// A label that is too long is cut, one that is unusable is dropped, and one that was not asked about is ignored.
	assert.ok((labels.mcp__foo__close_ticket?.en ?? "").startsWith("x".repeat(40)));
	assert.ok((labels.mcp__foo__close_ticket?.en ?? "").length <= 41);
	assert.equal(labels.mcp__foo__close_ticket?.fr, undefined);
});

test("an answer that is not JSON leaves every tool with its id", () => {
	assert.deepEqual(parseToolLabels("I could not name these tools.", ["mcp__foo__update_ticket"]), {});
	assert.deepEqual(parseToolLabels('{"mcp__foo__update_ticket": "Updating"}', ["mcp__foo__update_ticket"]), {});
});

test("a label is one clean line", () => {
	assert.equal(cleanLabel('  "Searching **the** web."  '), "Searching the web");
	assert.equal(cleanLabel("   "), undefined);
});

test("the naming request sends one labelled line per tool and asks for JSON", async () => {
	const asked: { system: string; user: string }[] = [];
	const models = {
		completeSimple: async (_model: unknown, context: { systemPrompt: string; messages: { content: string }[] }) => {
			asked.push({ system: context.systemPrompt, user: context.messages[0]?.content ?? "" });
			return {
				stopReason: "stop",
				content: [
					{
						type: "text",
						text: JSON.stringify({
							mcp__foo__update_ticket: { en: "Updating a ticket", fr: "Mise à jour d’un ticket" },
						}),
					},
				],
			};
		},
	};
	const labels = await generateToolLabels(
		// biome-ignore lint/suspicious/noExplicitAny: the fake stands in for a caller this test does not exercise
		models as any,
		// biome-ignore lint/suspicious/noExplicitAny: as above
		{} as any,
		[{ name: "mcp__foo__update_ticket", description: "Set the status of\none ticket." }],
		AbortSignal.timeout(1_000),
		() => {},
	);
	assert.deepEqual(labels, { mcp__foo__update_ticket: { en: "Updating a ticket", fr: "Mise à jour d’un ticket" } });
	assert.match(asked[0]?.system ?? "", /Answer with JSON only/);
	assert.equal(asked[0]?.user, "- mcp__foo__update_ticket: Set the status of one ticket.");
});
