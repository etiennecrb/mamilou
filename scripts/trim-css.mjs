// Takes the rules that ask what the whole page has inside, `html:has(...)`, out of the stylesheet just built. Basecoat
// has a few, which keep a page from scrolling under an open dialog. Here the page itself never scrolls (styles/app.css),
// and the browser searched all of it for that dialog each time anything changed, a letter typed say: 35 of the 50 ms one
// took on a mid-range phone, in a conversation of 200 turns.
import { readFileSync, writeFileSync } from "node:fs";

const stylesheet = new URL("../public/app.css", import.meta.url);
writeFileSync(stylesheet, readFileSync(stylesheet, "utf8").replace(/(?<=[{};])html:has\([^{}]*\{[^{}]*\}/g, ""));
