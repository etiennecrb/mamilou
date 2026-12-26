// Where the app's skills are, for the start that loads them.

import { fileURLToPath } from "node:url";

/** The app's skills, found from this module (in `src/` or `dist/`), not from the current directory. */
export const SKILLS_DIR = fileURLToPath(new URL("../../skills", import.meta.url));
