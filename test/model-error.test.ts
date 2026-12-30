// What a model's failed answer says on a page: the provider's own words when it gave some, never the page of a proxy
// nor the JSON around them. The texts are what pi-ai's clients left against a server that answered so.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modelErrorOf, shortModelError } from "../src/shared/model-error.ts";
import { modelErrorText } from "../src/ui/model-error.ts";

const PAGE =
	'<!DOCTYPE html>\n<html lang="en-US">\n<head><title>api.example | 502: Bad gateway</title></head>\n<body><h1>Bad gateway</h1></body></html>';
const KEY = '{"type":"authentication_error","message":"invalid x-api-key","code":"invalid_api_key"}';
const CREDIT = "Your credit balance is too low to access the API.";

const FAILED = "le service du modèle a répondu par une erreur";
const CUT_OFF = "la connexion au service du modèle a échoué";

/** The text an answer left, what it holds, and what a page says of it in French. */
const CASES: [string, { status?: number; words?: string }, string][] = [
	// A proxy's page in front of the provider, as each client keeps it.
	[`502 ${PAGE}`, { status: 502 }, `${FAILED} (502)`],
	[`OpenAI API error (502): 502 ${PAGE}`, { status: 502 }, `${FAILED} (502)`],
	[`Mistral API error (502): ${PAGE}`, { status: 502 }, `${FAILED} (502)`],
	[JSON.stringify({ error: { message: PAGE, code: 502, status: "Bad Gateway" } }), { status: 502 }, `${FAILED} (502)`],
	// The provider's own words, alone or in its JSON.
	["401 invalid x-api-key", { status: 401, words: "invalid x-api-key" }, "invalid x-api-key (401)"],
	[`401: ${KEY}`, { status: 401, words: "invalid x-api-key" }, "invalid x-api-key (401)"],
	[`OpenAI API error (401): ${KEY}`, { status: 401, words: "invalid x-api-key" }, "invalid x-api-key (401)"],
	[
		`Mistral API error (401): {"type":"error","error":${KEY},"message":"invalid x-api-key"}`,
		{ status: 401, words: "invalid x-api-key" },
		"invalid x-api-key (401)",
	],
	[`{"type":"error","error":${KEY},"message":"other"}`, { words: "invalid x-api-key" }, "invalid x-api-key"],
	[`400 ${CREDIT}`, { status: 400, words: CREDIT }, "Your credit balance is too low to access the API (400)"],
	['{"detail":"Not enough credits"}', { words: "Not enough credits" }, "Not enough credits"],
	['{"error":"overloaded"}', { words: "overloaded" }, "overloaded"],
	["overloaded", { words: "overloaded" }, "overloaded"],
	// A gateway's JSON that quotes the provider's, as text.
	[
		JSON.stringify({ error: { message: '{"error":{"message":"The model is overloaded.","code":503}}', code: 503 } }),
		{ status: 503, words: "The model is overloaded." },
		"The model is overloaded (503)",
	],
	// Words before a body that has none.
	[`Compaction failed: 502 ${PAGE}`, { words: "Compaction failed: 502" }, "Compaction failed: 502"],
	// Cut before its end, as a scheduled run's line kept it.
	[
		'OpenAI API error (401): {"type":"authentication_error","message":"invalid \\"x-api-k…',
		{ status: 401, words: 'invalid "x-api-k…' },
		'invalid "x-api-k… (401)',
	],
	['{"error":{"message":"<!DOCTYPE html>\\n<html lang=\\"en-US\\">\\n<head><title>api…', {}, "erreur inconnue"],
	// Nothing in the answer.
	["500 status code (no body)", { status: 500 }, `${FAILED} (500)`],
	["OpenAI API error (500): 500 status code (no body)", { status: 500 }, `${FAILED} (500)`],
	['{"error":{"message":"","code":500,"status":"Internal Server Error"}}', { status: 500 }, `${FAILED} (500)`],
	[
		"Mistral API error (500): Internal Server Error",
		{ status: 500, words: "Internal Server Error" },
		"Internal Server Error (500)",
	],
	["", {}, "erreur inconnue"],
	// No answer, or one cut short.
	["Connection error.: bad port", { words: "Connection error.: bad port" }, CUT_OFF],
	["fetch failed: read ECONNRESET", { words: "fetch failed: read ECONNRESET" }, CUT_OFF],
	["Request timed out after 600000ms", { words: "Request timed out after 600000ms" }, CUT_OFF],
	["terminated", { words: "terminated" }, CUT_OFF],
	["Stream ended without finish_reason", { words: "Stream ended without finish_reason" }, CUT_OFF],
	[
		"Mistral response headers timed out after 9000ms",
		{ words: "Mistral response headers timed out after 9000ms" },
		CUT_OFF,
	],
	["WebSocket idle timeout after 9000ms", { words: "WebSocket idle timeout after 9000ms" }, CUT_OFF],
	// A provider's own sentence that only looks like one of those, or like a status.
	[
		"Your trial timed out: add a card.",
		{ words: "Your trial timed out: add a card." },
		"Your trial timed out: add a card.",
	],
	["500 tokens is over the limit.", { words: "500 tokens is over the limit." }, "500 tokens is over the limit."],
	// The model stopped by itself.
	[
		"Provider finish_reason: content_filter",
		{ words: "Provider finish_reason: content_filter" },
		"le modèle s’est arrêté avant la fin de sa réponse (content_filter)",
	],
];

test("a model's failed answer is read for what it says, never for its page or its JSON", () => {
	for (const [text, held, said] of CASES) {
		assert.deepEqual(modelErrorOf(text), held, text);
		assert.equal(modelErrorText("fr", text), said, text);
		assert.doesNotMatch(modelErrorText("en", text), /[<{]|status code/, text);
	}
	assert.equal(modelErrorText("en", undefined), "unknown error");
	assert.equal(modelErrorText("en", `502 ${PAGE}`), "the model's service answered with an error (502)");
});

test("a failed answer kept in short reads back the same", () => {
	for (const [text, held] of CASES) {
		assert.deepEqual(modelErrorOf(shortModelError(text)), held, text);
	}
	assert.equal(shortModelError(`OpenAI API error (502): 502 ${PAGE}`), "502");
	assert.equal(shortModelError(`401: ${KEY}`), "401 invalid x-api-key");
});

test("a failed answer's words fit on a page, one line without what a reader cannot see", () => {
	const { words = "" } = modelErrorOf(`400 ${"word ".repeat(200)}`);
	assert.ok(words.length <= 300 && words.endsWith("…"), words);
	assert.deepEqual(modelErrorOf("429 Slow\u200b down.\nCheck your plan."), {
		status: 429,
		words: "Slow down. Check your plan.",
	});
	const deep = Array.from({ length: 6 }).reduce<string>((inside) => JSON.stringify({ message: inside }), "at last");
	assert.doesNotThrow(() => modelErrorOf(deep));
});
