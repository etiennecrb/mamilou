<img alt="" src="website/public/favicon.svg" width="56">

# Mamilou

A self-hosted AI assistant for the whole family.

Everyone at home uses the same assistant, each in a space of their own, and shares what they choose. It runs on a machine of yours, with your own keys from the AI providers you pick. It is free software, under the AGPL.

- **BYOK.** Anthropic, OpenAI, Mistral, Google, Fireworks, OpenRouter and more. Use one or several, let each person pick the model, and pay the provider directly. Models that run at home aren't supported yet.
- **Multi-user.** Each person has their own conversations, notes, connectors and monthly limit. What they share, everyone can ask about and add to.
- **Multi-surface.** One web app that installs on phones, tablets and computers, with notifications. Start on one, finish on another.
- **Self-hosted.** One Node process, one SQLite file, and Docker Compose. People sign in with Tailscale, Cloudflare Access or the proxy you already run.

**[Website](https://mamilou.dev/)** · **[Administrator guide](https://mamilou.dev/docs/install/)** · **[User guide](https://mamilou.dev/docs/join/)** · **[Architecture](ARCHITECTURE.md)**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="website/public/shots/conversation-dark.webp">
  <img alt="Mamilou on a laptop. In a conversation shared with the family, it suggests a lunch for seven that suits what each person can't eat. Sam asks for what is missing to go on the shopping list, and the list is open beside it, sorted by shelf." src="website/public/shots/conversation-light.webp">
</picture>

## What it does

- **Everyday questions.** Homework, recipes, a trip, a letter to the landlord. When only you can decide, it asks, with answers to tap. In a long task, it shows its plan.
- **Files and voice.** Send photos, PDFs and office files, and get files back: a letter, a spreadsheet, slides. Dictate a question, and listen to the answer.
- **The web, maps and photos.** It reads pages and gives its sources, and shows places, routes, the weather and real photos in the answer.
- **Conversations that last.** They survive a restart, carry on from a phone to a laptop, and are found again by search. Edit a message or branch off to try another way, and the first one stays as it was.
- **One conversation for several people.** Share it, and everyone writes in it under their own name. Until then, nobody else sees it.
- **A memory you can read.** It keeps notes: one about the family, which every conversation sees, and others by topic, a person's or everyone's. Each save shows in the answer, with an Undo.
- **Projects and documents.** Keep conversations, notes and files together. Add the insurance contract once, and anyone can ask what is in it.
- **Scheduled tasks.** A summary every weekday morning, a reminder on the day a bill is due.
- **The family calendar.** It looks up a date, and adds those of a letter from school once you say yes.
- **Small apps.** A shopping list, the chores, pocket money: say what you need, and it builds it. Use it on your phone, or tell the assistant. The apps run on [Cliquet](https://github.com/etiennecrb/cliquet), a sister project, which checks each change against the app's rules and keeps every version.
- **Connectors.** Add any remote MCP server, for everyone or with each person's own account, and say what each tool may do.

The interface is in English and French, in light and in dark.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/public/shots/ask-photos-phone-dark.webp">
    <img alt="On a phone, someone asks where the northern lights get their colours. Mamilou answers in two sentences, with real photos and their credits." src="website/public/shots/ask-photos-phone-light.webp" width="32%" align="top">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/public/shots/ask-dates-phone-dark.webp">
    <img alt="Sam sends a photo of a letter from school. Mamilou finds two dates in it, warns that one falls when Sam works late, and shows both events with a button to add them to the calendar." src="website/public/shots/ask-dates-phone-light.webp" width="32%" align="top">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/public/shots/together-phone-dark.webp">
    <img alt="Three people plan a weekend at the lake in one shared conversation. Mamilou answers each by name, and puts it all in one plan." src="website/public/shots/together-phone-light.webp" width="32%" align="top">
  </picture>
</p>

These screens are the real app. The family is made up.

## Try it

On your laptop, with Node 24 and without any key:

```bash
git clone https://github.com/etiennecrb/mamilou.git
cd mamilou
npm install
npm run dev
```

Open http://localhost:8080. A scripted model answers, so you can see most of the interface at no cost. It knows a few tricks: "make a plan", "ask me something", "remember that Noa can't eat peanuts". In Chrome, http://sam.localhost:8080 is a second person. Everything stays in the folder `data`: delete it to start over.

## Run it

You need:

- a Linux machine, x86-64, with 4 GB of memory and 20 GB of disk;
- Docker Engine 26 or later, with Compose;
- a key from at least one model provider;
- a Tailscale account, or a domain on Cloudflare. Neither needs an open port.

```bash
git clone https://github.com/etiennecrb/mamilou.git ~/mamilou
cd ~/mamilou
cp .env.example .env
# Fill in .env, then:
docker compose up -d --build
```

`.env.example` explains every line. These are the ones that matter:

```ini
# The way in, tailscale or cloudflare, and the apps
COMPOSE_PROFILES=tailscale,apps
TS_AUTHKEY=your-auth-key

# You, then the family, by the address they sign in with, and your time zone
OWNER_EMAIL=alex@example.com
FAMILY=sam@example.com,noa@example.com
TZ=Europe/London

# Your own keys, one or several, and the models that people can pick
MISTRAL_API_KEY=your-key
MODELS='{"default":"everyday","models":{"everyday":{"model":"mistral/mistral-large-latest","thinking":"low"}}}'

# Three secrets of its own: openssl rand -base64 32 makes the first, openssl rand -hex 32 the others
CONNECTOR_KEY=
CLIQUET_EMBED_TOKEN=
CLIQUET_SECRET_KEY=
```

With Cloudflare Access, `CLOUDFLARE_TUNNEL_TOKEN`, `ACCESS_TEAM` and `ACCESS_AUD` take the place of `TS_AUTHKEY` and `FAMILY`.

Or let a coding agent do it. Start yours on that machine, and tell it:

> Set up Mamilou on this machine. Clone https://github.com/etiennecrb/mamilou to ~/mamilou, then follow “With a coding agent” in website/docs/install.md.

The [administrator guide](https://mamilou.dev/docs/install/) has each step, then backups, updates, limits and connectors. Its pages are in this repository too, in [`website/docs/`](website/docs/).

## Security

- **Mamilou has no passwords.** Tailscale, Cloudflare Access or your proxy says who each person is, and anyone else is refused.
- **People are apart.** Someone else's private conversation, note or document answers as if it didn't exist, to the page and to the model alike. Only a person can share one. The Family note is for everyone: Mamilou writes there what helps you all, such as an allergy.
- **Commands run in a container of the conversation's own,** without network, keys or database.
- **Each tool has a mode:** always, never, ask on a card, or judged by a second model, which reads the call and what people wrote, never the pages or files. A change to the calendar and a new scheduled task always wait for a person.
- **What the model writes is untrusted.** It is shown without HTML, under a strict content security policy.
- **Nothing is lost by accident.** Each step of a conversation is stored as it happens, so a crash resumes a run. A change to a note or an app can be undone.

**What leaves your machine:** conversations go to your model provider, with the start of each document you store. The words of a picture search go to Wikimedia Commons, and encrypted notifications to the browser's push service. With Cloudflare Access, everything passes through Cloudflare, which could read it. The web, maps, the calendar, a cloud voice and other connectors get what they need, once you add them.

**Where it stops:** conversations and files aren't encrypted on the disk. Mamilou holds the Docker socket, so give it a machine of its own, or rootless Docker. A web page or a file can still try to trick the model. And no outside expert has checked any of this.

The [trust model](website/docs/trust-model.md) sets out each boundary and its limits, and what each service sees. Report a weakness privately, never in an issue, as [SECURITY.md](SECURITY.md) says.

## Status

Mamilou is a personal project, mostly written with coding agents following [AGENTS.md](AGENTS.md).

It is young, so expect a rough edge here and there. Pi Durable, which keeps the conversations, is experimental, so Mamilou pins exact versions of it. The amounts it shows are estimates: set a spending limit at your provider too.

## Built with

Mamilou itself is one Node process and one SQLite file, which is all a family needs. [Hono](https://hono.dev) renders the pages on the server, with [Basecoat](https://basecoatui.com), [htmx](https://htmx.org) and server-sent events. [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable) runs the assistant and keeps every step on disk. [Cliquet](https://github.com/etiennecrb/cliquet) runs the family's apps in a second container, with their data and their versions. It is optional: without it, lists stay in notes. Third-party services come in through [MCP](https://modelcontextprotocol.io), and the assistant's skills follow the [Agent Skills](https://agentskills.io/specification) format. [ARCHITECTURE.md](ARCHITECTURE.md) gives the main decisions and their reasons.

## Contributing

Issues are welcome. Pull requests are closed for now: [CONTRIBUTING.md](CONTRIBUTING.md) says why.

## Licence

Mamilou is under the [GNU Affero General Public License v3.0 only](LICENSE). Whoever runs a modified Mamilou for others must offer them its source.

Vendored libraries keep their own licences: Basecoat (MIT), htmx and idiomorph (0BSD), PDF.js (Apache 2.0), and the fonts Inter and Bricolage Grotesque (SIL Open Font License 1.1), copied into `public/vendor/` by `scripts/copy-vendor.mjs`. The icons are Lucide's (ISC), some from Feather (MIT): see [`src/ui/icons.LICENSE`](src/ui/icons.LICENSE).

The name Mamilou and its logo are not licensed.
