// Imported before anything else by every test that loads the app, which then reads none of the settings of whoever runs
// it, such as a key it would use or a sign-in it would ask for, and keeps its data in a folder made for that file's
// tests and removed after them. The threads that name nobody are the owner's, as the app says of its own owner when it
// opens, for the tests that read them without opening it. A test that needs a setting sets it, then imports the app with `await import`.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after } from "node:test";
import { setFirstOwner } from "../src/extensions/conversations/threads.ts";

// Every setting has its name in capitals in `config.ts`, the one module that reads them: quoted, or as `env.NAME`.
const config = readFileSync(join(import.meta.dirname, "../src/config.ts"), "utf8");
for (const [, quoted, read] of config.matchAll(/"([A-Z][A-Z_]+)"|\benv\.([A-Z_]+)/g)) {
	delete process.env[quoted ?? read ?? ""];
}

const dir = mkdtempSync(join(tmpdir(), `mamilou-${basename(process.argv[1] ?? "", ".test.ts")}-`));
process.env.DATA_DIR = dir;
setFirstOwner("me@localhost");
after(() => rmSync(dir, { recursive: true, force: true }));
