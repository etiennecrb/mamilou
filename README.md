# Mamilou

An AI assistant for the whole family, that the family runs and owns.

Everyone at home gets the same assistant, from any phone or laptop: to plan a trip, keep the shopping list, remember who is allergic to what, read the letter from the school or send a summary every morning. Each person keeps their own conversations and notes, and shares only what they choose. The family runs it on its own server, so it answers to the family alone: no vendor, no advertiser and no employer has a say in it.

Mamilou is free software, under the AGPL. It is in English and French, installs to a phone's home screen, and comes with light and dark themes.

**[What it does](#what-it-does)** · **[Safe by design](#safe-by-design)** · **[Try it](#try-it)** · **[Architecture](ARCHITECTURE.md)**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/conversation-dark.webp">
  <img alt="A conversation in Mamilou: asked about repainting a room, the assistant answers with a card of three rooms to choose from, and the sidebar lists the family's other conversations" src="docs/assets/conversation-light.webp">
</picture>

## What it does

- **Conversations that last.** They survive restarts, carry on from a phone to a laptop, and are found again by search. Edit a message to try another way, or branch a conversation to explore one, and the first stays as it was.
- **A memory you can read.** The assistant keeps notes as it goes: one about the family that every conversation sees, and notes on each topic, a person's or the family's. Every save shows in the answer, with an Undo, and every note keeps its history.
- **Projects and documents.** Group conversations with their own note and files. The family's documents are listed to every conversation, and read only once someone allows it.
- **Scheduled tasks.** A summary every weekday morning, a reminder on the day a bill is due. The assistant proposes them on a card, and nothing runs until you approve.
- **The family's apps.** A shopping list, chores, pocket money, a reading log: small apps the assistant makes and uses, kept in [Cliquet](https://github.com/etiennecrb/cliquet), which checks every change against the app's rules and keeps every version.
- **Tools that do real work.** Search and read the web with sources, look up places, weather and routes, read and propose changes to the family calendar, show pictures, and work on PDFs, office files and photos in a sandbox.
- **Connectors.** The family's admin adds any remote MCP server, after reviewing what its tools do. Each person can sign in to their own services.
- **Questions on a card.** When only you can decide, the assistant asks with options to tap, and shows its plan as it works through a task of several steps.

## Safe by design

An assistant you have to watch is a chore. Mamilou puts safety in the structure, so it can act on its own and still keep your attention for the decisions that are truly yours.

- **What a person keeps is theirs.** Another person's conversation, note or document answers as if it did not exist, to the page and to the model alike. Sharing is always a person's act, never the model's.
- **The model proposes, a person decides.** Each tool has a mode: always, never, ask on a card, or judged by a guard model that reads only your own words, never the pages and files the conversation brought in. A change to the calendar or a new scheduled task always waits for your approval.
- **Commands run off-box.** The assistant's shell runs in a separate sandbox with no network, no key and no database, each conversation as its own user.
- **Model output is untrusted.** It renders without HTML, under a strict content security policy, so nothing it writes runs as script in the page.
- **Nothing is lost by accident.** Every step of a conversation is stored as it happens, so a crash resumes a run instead of losing it. Every note edit can be undone, and every app change reverted.
- **What leaves the server is listed.** Conversations go to the model provider, and a search, a map or a calendar lookup to its service only while its connector is on. The [trust model](docs/trust-model.md) names each one and what it sees.
- **Identity comes from outside the app.** There are no passwords in Mamilou: a sign-in service in front of it says who each person is.

The trust model sets out each boundary and its limits. To report a weakness, see [SECURITY.md](SECURITY.md).

## Try it

You need Node 24 or later.

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:8080. With no configuration, a fake model answers: it thinks, writes Markdown, calls tools and asks on cards, so you can try the whole interface with no API key and no cost. Ask it to "make a plan", "ask me" something, or "remember that" something.

To see two people, open `localhost` and `marie.localhost` side by side. To use a real model, the web, maps, the calendar and the sandbox, set the variables in [docs/configuration.md](docs/configuration.md).

## Status

Mamilou is a personal project, used every day by one family, and mostly written with coding agents following [AGENTS.md](AGENTS.md).

Running it for your own family is possible but not simple yet. Today it expects Cloudflare Access or a proxy that signs people in, such as Tailscale Serve, in front of it, a Fly Sprite or Docker on the same machine for the sandbox, and a model from any provider pi-ai supports, with that provider's own key. [The administrator guide](https://mamilou.etienne-dab.workers.dev/docs/install/) has the steps, by hand or with a coding agent. Pi Durable, which keeps the conversations, is experimental, so the app pins exact versions of it. The app's usage caps are estimates, so also set a spend limit in your provider's console.

## Built with

One Node process and one SQLite file, which is all a family needs. [Hono](https://hono.dev) renders the pages on the server, with [Basecoat](https://basecoatui.com), [htmx](https://htmx.org) and server-sent events. [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable) runs the assistant and keeps every step on disk. Third-party services come in through [MCP](https://modelcontextprotocol.io), and the assistant's skills follow the [Agent Skills](https://agentskills.io/specification) format. [ARCHITECTURE.md](ARCHITECTURE.md) gives the main decisions and their reasons.

## Contributing and security

Issues are welcome. Pull requests are closed for now: [CONTRIBUTING.md](CONTRIBUTING.md) says why. Report a vulnerability privately, never in an issue, as [SECURITY.md](SECURITY.md) says.

## Licence

Mamilou is under the [GNU Affero General Public License v3.0 only](LICENSE). Whoever runs a modified Mamilou for others must offer them its source.

Vendored libraries keep their own licences: Basecoat (MIT), htmx and idiomorph (0BSD), PDF.js (Apache 2.0), and the fonts Inter and Bricolage Grotesque (SIL Open Font License 1.1), copied into `public/vendor/` by `scripts/copy-vendor.mjs`. The icons are Lucide's (ISC), some from Feather (MIT): see [`src/ui/icons.LICENSE`](src/ui/icons.LICENSE).

The name Mamilou and its logo are not licensed.
