# AGENTS.md

Instructions for coding agents working in this repository. This is the only agent instructions file.

## What Mamilou is

Mamilou is a family AI assistant: each person of one family signs in through Cloudflare Access or a sign-in proxy and talks with a model, in conversations grouped in projects. The assistant keeps notes between conversations, reads the family's documents once a person allows it, runs scheduled tasks a person approved, uses the family's apps in Cliquet, the web, maps and the family calendar, and runs commands in a Fly Sprite or a Docker container on the same machine. It is one TypeScript process on Node 24: Hono, server-rendered Hono JSX with Basecoat and htmx, and Pi Durable on SQLite. Read [README.md](README.md) for what Mamilou is, [ARCHITECTURE.md](ARCHITECTURE.md) for the decisions and their reasons, [website/docs/](website/docs) for the settings and the trust model, and the code for the how.

## Repository map

| Path | Contents |
| --- | --- |
| `ARCHITECTURE.md` | The main architectural decisions, each with its reason |
| `SECURITY.md`, `CONTRIBUTING.md` | How to report a vulnerability, and why pull requests are closed for now |
| `src/server/` | HTTP: the entrypoint, the middleware (`app.tsx`), the routes by area (`routes/`), what they answer with (a page's frame in `frame.tsx`, its content in `contents.tsx`, a change's answer in `changes.tsx`) and the live updates (`stream.ts`) |
| `src/agent/` | The assistant on Pi Durable, put together from the extensions by `agent.ts` and `extensions.ts`; its start, what spans several extensions, such as a person who leaves, and the services that stand in during development (`dev-…`). Knows nothing of HTTP |
| `src/extensions/` | A folder for each thing the assistant can do or keep: conversations, notes, routines, libraries, connectors, apps, the sandbox and the rest. The modules of one subject start alike (`apps-…`, `catalog-…`, `note-…`), and its `…-model.ts` holds its shapes and names |
| `src/shared/` | What several extensions use and knows none of them: the MCP client, the models, the sealing of secrets, files, text and dates |
| `src/ui/` | The pages, in Hono JSX |
| `src/config.ts`, `src/i18n.ts` | The environment variables, and the English and French copy |
| `public/` | The page's client modules (`app/`), the service worker, the icons and the manifest |
| `styles/` | Tailwind and Basecoat entry, and the palette |
| `skills/` | The assistant's skills, in the Agent Skills format |
| `scripts/` | `sprite.sh`, the Sprites and how the programs get into them; `sandbox-packages.txt` and `sandbox-requirements.txt`, those programs and Python libraries, which the local sandbox's image installs too; `sandbox-check.sh`, that image checked as the app runs it, and `skills-check.py`, the document skills' scripts in it; `browser-check.mjs`, the pages in real browsers; `copy-vendor.mjs`, the vendored browser libraries; `trim-css.mjs`, what the built stylesheet goes without; `commit-msg.mjs`, the commit message check; `lint-requirements.txt`, the script linters |
| `docker/` | The images: `Dockerfile` and the entrypoint that runs the app, beside the Cloudflare Tunnel connector when a tunnel token is set; `sandbox.Dockerfile`, the local sandbox's, one container per conversation; `tailscale-serve.json`, how the compose file's Tailscale container serves the app |
| `compose.yaml`, `.env.example` | Self-hosting on one machine with Docker Compose: the app, its sandbox image, a way in (Tailscale or Cloudflare) and, in the `apps` profile, the deployment's own Cliquet; and the settings it reads from `.env` |
| `website/`, `wrangler.jsonc` | The public site, on Cloudflare: `public/`, the landing page, its styles and its pictures, some of them the README's too, with no build step; `docs/`, the project's docs in Markdown, which Zensical builds into `public/docs/` with `zensical.toml` and `docs-theme/`; and how Cloudflare builds and serves them |
| `test/` | `node:test` files, one per area, and what several of them share (`…-fixture.ts`) |

## Commands

```bash
npm install          # Node 24+ (.node-version); also installs the git hooks
npm run format       # Biome
npm run lint         # npm run lint:fix fixes most
npm run typecheck
npm test             # every file; one file: node --test --import tsx test/render.test.ts
npm run check:ci     # Biome CI, type check, tests and the build: the definition of done
npm run lint:scripts # Ruff and ShellCheck on the skills' Python and the shell scripts; pip install -r scripts/lint-requirements.txt
npm run build:assets # CSS and vendored scripts, after a new Tailwind class or a change in styles/
npm run build && node scripts/browser-check.mjs chromium   # every page in a real browser
npm run build:docs   # the site's docs, in a Python environment of your own (python3 -m venv); fails on a broken link
npx wrangler dev     # the site with its docs and its headers, on localhost:8787
docker build --platform linux/amd64 -f docker/Dockerfile .
docker build --platform linux/amd64 -f docker/sandbox.Dockerfile -t mamilou-sandbox . && scripts/sandbox-check.sh
```

### A local instance

**Never start `npm run dev` on the default port or data dir:** someone's own server may run on `:8080` against `./data`, and a second process would break the one-writer rule. Start one of your own, with an empty database and a free port:

```bash
bash -c 'set -m; dir=$(mktemp -d /tmp/mamilou-agent.XXXXXX); DATA_DIR=$dir PORT=0 npm run dev > "$dir/server.log" 2>&1 & echo "pgid=$! dir=$dir"'
```

- The URL is the `mamilou listening on …` line in `<dir>/server.log`. Stop only what you started, with `kill -- -<pgid>`, never `pkill` on a shared pattern.
- On `localhost` you are the administrator, and on `<name>.localhost` the person `<name>@localhost`.
- With the settings of `website/docs/settings.md` and `website/docs/advanced.md` in its environment, the same command runs with the real services, which are billed. A Sprite of its own comes from `scripts/sprite.sh new` and goes with `scripts/sprite.sh rm`: never another instance's or a deployment's. On Docker, a `SANDBOX_NAME` of its own does the same; its containers and the `<name>-work` and `<name>-app` volumes go with `docker rm` and `docker volume rm`.
- **Never read, print or store a secret yourself.** When a key is missing, say which.
- Without `MODELS`, the faux model answers: it thinks, writes Markdown and calls a tool, and asks with a card for "ask me", saves for "remember that …", fails for "fail", makes a plan for "make a plan", proposes a task for "schedule: …". `src/agent/dev-model.ts` lists the rest.

## Coding conventions

- Strict TypeScript, Biome only, with the rules `biome.json` adds. `noUncheckedIndexedAccess` is on. Export only what another module uses.
- The skills' Python follows `ruff.toml`, and the shell scripts ShellCheck. A disabled check says why, on the line before.
- An extension in `src/extensions/` imports no other and nothing of the app, and `src/shared/` knows none: pass what it needs to it. No extension has a tie left, and `test/ties.test.ts` refuses a new one: `test/ties.json` stays empty. The app reaches no document of an extension (`defineDoc`): add a function to the extension that answers the question or does the act, never one that hands back the stored draft. What an extension needs is one exported type, `…Needs`: say `| undefined` rather than make a part optional, and hold a function as a property. `test/needs.test.ts` checks it.
- Exact dependency versions, `package-lock.json` committed. `@earendil-works/*` and the Sprites packages are pinned on purpose: read their changelogs before a bump, and their `README.md` and `.d.ts` files before using an API, since they are newer than your training. A Pi Durable upgrade may migrate the database forward only: tell the user to copy `./data` first.
- A new environment variable goes in `src/config.ts`; `process.env` is read nowhere else. One that `compose.yaml` passes on from `.env` also goes in `.env.example` and in a table of `website/docs/settings.md`, any other in the last table of `website/docs/advanced.md`. Tests check both.
- The text of the pages goes in `src/i18n.ts`. What an extension writes itself, such as a notification, goes in its own `texts.ts`. Both are in English and in French with **tu**, but for the conversations' notices, stored in English and worded again by the page. The assistant's name is `{assistant}` in the copy and `assistantName()` in code, never written in.
- When a request fails, the person reads why, in their language. A route refuses with `sayWhy` (`src/server/http.ts`), the only words the page shows, and sends nothing else with them: a page's content is drawn again a moment later, without them. Only a form that someone filled in comes back, as they typed it, with why at its top. An extension refuses with a `Refusal` that names its problem, which `src/ui/refusal-words.ts` words. The page says it in a toast, or on the line that `data-refusal` names; an empty `data-refusal` means that a module of the page says it, or that nobody asked (`public/app/connection.js`).
- No inline style, event handler or CDN: the CSP allows only the app's own files. Basecoat components first, Tailwind classes otherwise. Check a layout at desktop width, at 390 px and on an emulated phone.
- A third-party service comes in through its MCP server. A hand-written tool never has a credential in reach.
- `skills/app-guide/` is how the assistant explains the app: it changes with what a person sees. A skill that runs commands uses only what `scripts/sprite.sh bootstrap` installs; check a changed script in a throwaway Sprite (`scripts/sprite.sh new --bootstrap`).
- Tests are `node:test`, named as a sentence about behaviour. They render JSX, call routes through `createApp`, and fake Pi Durable, MCP servers, Cliquet, the Sprite and Docker's Engine API. No test reaches the network; `test/sandbox-docker-real.test.ts` runs against a real Docker only when asked, as CI's `sandbox` job does on the image it builds.
- Never edit or commit what is generated: `public/app.css`, `public/vendor/`, `dist/`, `data/`.

## Commits

`<type>(<scope>): <summary>`, then a blank line and a body.

- **Type:** one of
  - `feat`: new behaviour, a new look included;
  - `fix`: a bug, slowness or a layout that hurts someone included;
  - `docs`: words only;
  - `test`: tests only;
  - `refactor`: no change in behaviour, formatting and a speed-up nobody was waiting for included;
  - `chore`: the rest, such as dependencies, CI and tooling.
- **Scope:** optional. The area touched, one of the following, each also an `area:<scope>` label on issues:
  - `chat`: conversations and projects: the composer, the transcript, branches, edits, search and live updates;
  - `agent`: the model and its loop: the prompt, thinking, compaction, tool modes, the guard and the faux model;
  - `notes`: what the assistant keeps between conversations: notes, their steps, recaps and tidying;
  - `library`: the family's documents: libraries, attachments, artifacts, the file viewer and descriptions;
  - `schedules`: scheduled tasks: proposals, approval, runs and the Scheduled page;
  - `connectors`: MCP servers, the catalog, per-person sign-ins, and the built-in web, maps and calendar;
  - `apps`: the family's apps in Cliquet: using, making and showing them;
  - `sandbox`: the Sprite and the Docker sandbox: shell and file tools, the launcher, the containers, the skills' programs and `scripts/sprite.sh`;
  - `skills`: the assistant's skills in `skills/`, `app-guide` included;
  - `auth`: sign-in through Cloudflare Access or a proxy's header, the family's people and the owner;
  - `ui`: the rest of the interface: layout, sidebar, settings, theme, phone and installed app, and the copy;
  - `website`: the public site in `website/`: the landing page, the docs and how Cloudflare serves them;
  - `server`: the rest: settings, database, HTTP, the Docker image and self-hosting.

  A commit that touches only tests, dependencies, tooling or the repository's own config has no scope. The `commit-msg` hook checks the type, the scope and the summary, and CI checks every commit a push or pull request adds.
- **Summary:** lower case, no final period, at most 72 characters with the type, and says what changes in behaviour rather than which file.
- **Body:** why, and how it was checked.
- One logical change per commit, with its tests and docs. Formatting goes apart. The `pre-commit` hook formats staged files. `pre-push` runs Biome and the type check, not the tests: CI runs them on every pull request. Don't bypass the hooks.

## Definition of done

- `npm run check:ci` and `npm run lint:scripts` pass, and every CI job with them: `check` passes only when all do.
- A change a person sees is tried in a browser, in an instance of your own.
- `website/docs/` changes with a button, a command, a setting or a limit it names, and its `trust-model.md` with a boundary. `skills/app-guide/` changes with how a capability works, and `ARCHITECTURE.md` with an architectural decision. `README.md` is the project's front page, for tech people who may never open the site: it stands on its own, and changes only with what Mamilou is, never with each feature.

## The site's docs

`website/docs/` is the project's only documentation. It is two guides:

- **The administrator guide** is for the one person who runs Mamilou. They know Linux, Docker and a terminal, and may hand the page to a coding agent. It says what is Mamilou's own, briefly, and nothing they know already. Three of its pages are the exact reference: Settings, Other setups and the trust model.
- **The user guide** is for the whole family, who may never have used an assistant. It takes them by the hand.

Both keep to these rules:

- The trust model says what holds in every setup. What is particular to one, such as a Fly Sprite, goes in Other setups.
- One page for one thing to do. It has front matter with a `description` of 21 to 156 characters and a `lucide/` `icon`, a title, a sentence that says what the page is for, and one line in the `nav` of `zensical.toml`.
- Nothing goes in unless it was run, or read at its source. A price or a provider's term has its link and the day it was read, a duration is measured, and what nobody has tried says so.
- "You" is the person who runs Mamilou, except in the user guide. There, nobody is asked to know how the family gets in: only "Where your data goes" names a sign-in service, and what each person must do to get in is in the message that "Your family" gives to send. A button has the interface's English words, in bold.
- Tailscale and Cloudflare Access are two equal ways in. What differs between them is in tabs, `=== "Tailscale"` then `=== "Cloudflare Access"`, always with these names in this order: the reader's choice then follows them from page to page.
- A block of code says by its look what to do with it: ```` ```bash ```` is typed in a terminal, and ```` ```ini title=".env" ```` goes in the file it names. A quote, `>`, is a message to send to Mamilou.
- In the user guide, `<div class="steps" markdown>` goes around a numbered list of steps. `!!! warning` is for what can hurt, `??? note` for what most readers can skip, and there is no other aside. `website/docs/stylesheets/docs.css` lists the rest.
- A picture is of the real app, with the made-up family of the landing page (Alex and Sam, their teenager Noa, and Mia, who is 8 and has no account), or a drawing in the landing page's style. It comes once in light and once in dark, and its alternative text says what it shows.

## Data and writing

- Never commit real personal data. Tests and examples use made-up people.
- Never mention anyone's own deployment or real personal data in the code, the docs, a commit, an issue, a pull request or a comment: this repository is public and open source, and a deployment lives elsewhere (`ARCHITECTURE.md`). Say "a deployment", never which one, where it is or what it runs.
- Write docs in plain, short English sentences.
- The software is Mamilou in docs, logs and paths. The assistant, in the interface and the prompt, has the family's name.
