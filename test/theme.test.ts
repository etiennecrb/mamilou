// The palette works by cascade order: Basecoat's grayscale tokens load first, then styles/theme.css overrides them.
// If that import ever moves above Basecoat, the UI silently reverts to black and white.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("the palette loads after Basecoat", async () => {
	const app = await read("styles/app.css");
	const basecoat = app.indexOf('@import "basecoat-css";');
	const theme = app.indexOf('@import "./theme.css";');
	assert.notEqual(basecoat, -1, "app.css should import basecoat-css");
	assert.notEqual(theme, -1, "app.css should import theme.css");
	assert.ok(theme > basecoat, "theme.css must be imported after basecoat-css");
});

test("the palette defines the same tokens for both schemes", async () => {
	const theme = await read("styles/theme.css");
	assert.match(theme, /:root \{[^}]*--background: #fafaf9;/);
	assert.match(theme, /:root \{[^}]*--primary: #1c7247;/);
	assert.match(theme, /:root \{[^}]*--radius: 0.625rem;/);
	assert.match(theme, /:root \{[^}]*--bubble: #efeeeb;/);
	assert.match(theme, /\.dark \{[^}]*--bubble: #2a2a28;/);
	assert.match(theme, /\.dark \{[^}]*--background: #151514;/);
	assert.match(theme, /\.dark \{[^}]*--primary: #4cb57e;/);
	assert.match(theme, /\.dark \{[^}]*--sidebar-foreground: #edebe7;/);
	// What waits on the person has its own colour, in both schemes.
	assert.match(theme, /:root \{[^}]*--attention: #d97706;/);
	assert.match(theme, /\.dark \{[^}]*--attention: #f59e0b;/);
});
