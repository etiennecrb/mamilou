# Mamilou

A self-hosted AI assistant for one family, used from any phone or laptop.

You chat with an assistant in a web app that installs to the home screen. She is called Mamilou unless the family gives her another name (`ASSISTANT_NAME`): the interface, her notifications and her prompt all say that name. Each person signs in through Cloudflare Access and keeps their own conversations, notes and projects until they share them. The interface is in English and French, with light and dark themes.

## What it does

### Conversations

- **Kept until you delete them.** They survive restarts and crashes, and one started on a phone carries on from a laptop.
- **The sidebar** lists them by when someone last wrote in them, grouped by day: the ones waiting for your answer first, under Waiting for you, then the starred ones, then the ten latest, and Show more for the rest. A spinner marks the ones Mamilou is working on, an amber dot the ones waiting for your answer, whose cards say Your turn, and a branch's mark the branches.
- **The search** (Search in the sidebar, Ctrl K or ⌘K anywhere, and / on a page without a search of its own) finds what you read: conversations by their title and, from three letters on, by what was said in your 200 latest, each once, as the sidebar shows it; notes, documents, scheduled tasks and the family's apps by their names and words. It also starts a conversation, in a project too, opens a page, Settings, or switches to a light or dark theme. With nothing typed, it shows your latest conversations.
- **Each conversation's menu** stars, renames, archives (out of the list, where the search still finds it), shares or deletes it. A deleted conversation disappears at once; the next start erases it from the database, and from the Sprite with its files, unless a branch of it still shows its history, which then stays hidden until that branch goes too.
- **Editing a message** of yours (the pencil under it) sends it again as you rewrote it, with its files, and Mamilou answers it afresh: the conversation goes on from there as a new version, while the earlier one stays. Arrows under the message go from one version to another, and the sidebar shows the thread once, as the version last written in. What the earlier answers changed (a note, the calendar) stays changed, and Mamilou is told so. Starring, renaming, sharing, moving or deleting the thread does it to every version.
- **Ask again,** under Mamilou's last answer to your last message, or under its error when she failed before answering, makes a version that asks it once more, as it was. It is offered only when that answer changed nothing beyond the conversation: one that saved to a note, or used a connector you added, would do it twice.
- **Branch from here,** under each of Mamilou's answers in a conversation of your own, asks first, then starts a new conversation holding everything up to that answer, to try another direction while the first stays as it was. Its header says Branch, which links the conversation it came from. It keeps its source's project, sharing and connectors; a step allowed in the source for the whole conversation asks again there.
- **While Mamilou works,** her thinking and tool calls fold into one line that says what she is doing, then what she did. For a task of several steps she shows a plan and checks each step off.
- **When she needs you to choose,** she asks on a card of options to tap or tick, with room for an answer in your own words. Several questions are numbered, 1 of 3; on a keyboard, 1 to 9 pick an option and Enter sends.
- **The panel** beside the conversation (the header's panel button; a swipe to the left on a phone) shows the plan, the files attached and handed back, the notes the conversation read or changed, and the web pages its tools found. Each file there can be added to the documents, downloaded or deleted. Text files and PDFs open in the panel, and pictures over the whole screen.

### Notes

Mamilou keeps notes from one conversation to the next, as she goes and without being asked. Each note is one Markdown text.

- **Family** holds what helps in any conversation about each person and the home. Every conversation sees it, and everyone reads it.
- **Topic notes** (films to watch, a trip, a project's design) are a person's own or the family's. Mamilou opens one when a conversation touches it, and keeps it current. What is left to do is a checklist, whose boxes you tick on the note or in an answer that shows it.
- **Each save shows as a step**, and the answer links the note. Its chip under the answer, Saved to …, has an Undo that puts the note back as it was before that answer, through its history, then a Redo; when the note changed since, Undo asks first, and the newer change stays in the history. A conversation you come back to is told what changed meanwhile in the notes it read.
- **A note opens in the panel**, wherever its link is: to read, correct, archive or delete, with its earlier versions to restore, each linking the conversation that made the change.
- **The Notes page** lists the notes you read, Family pinned in its own card above them, with a search, and the archive and the trash folded at the end. `/notes/7` opens note 7 in the panel.

### Projects

A project groups related conversations. Make one with New project in the sidebar, or from a conversation's menu (Add to a project…).

- **Its page** shows its summary (Mamilou tidies your few words), its conversations with New conversation, its documents and its note, which its conversations read first.
- **In the sidebar** a project unfolds to its three latest conversations. Its menu (a long press on a phone) starts a conversation in it, archives it or deletes it.
- **Archiving** moves it to the Archived fold with everything as it was. **Deleting** takes its conversations out of it, and keeps its note or moves it to the trash.

### Documents (with a Sprite)

The family keeps its files on the Documents page, and a project keeps its own on its page. The code and Mamilou's tools call them a library.

- **Adding a file** under a name the library already has makes a new version of it. Mamilou describes each file in a sentence from the file itself: what it is, never what it says.
- **Each document's menu** downloads it, edits its description, shows its versions to open or restore, or deletes it.
- **Every conversation knows the family's documents** by their descriptions, and asks on a card before reading one, which you allow in that conversation or not. A project's conversations read its documents without asking, and the files they are given and make join them.
- **The composer's +** attaches files and holds the conversation's switches, the library among them, which flip with the menu left open; a small number on it counts those that are on.

### Scheduled tasks

Mamilou runs tasks at a set time with nobody watching, at most once a day: a summary every weekday morning, a reminder on the day a bill is due, a repeating task between two days.

- **She proposes one on a card** that shows all of it: what she will do, when and its next three runs, and whether it is yours or the family's. It is set up only once you approve. Changes and deletions go through the same kind of card.
- **The Scheduled page** opens on the task that runs next, its time large, with Run now. It then lists yours, then the family's, each row with its time, when it runs next and how its latest run went, its prompt and latest runs folded. Its menu runs one now, pauses, changes, archives or deletes it, and mutes a family one for you alone.
- **Each run is a new conversation**, marked with a clock, which notifies its person (for a family one, everyone who did not mute it). A run whose job is done pauses its schedule and says why. A run with nothing to report notifies nobody and stays out of the sidebar. A run more than six hours late is skipped, and its line says so.

### Apps (with Cliquet)

Small apps the family keeps and Mamilou uses: a shopping list, chores, pocket money, a reading log. Each is an app in [Cliquet](https://github.com/etiennecrb/cliquet): its data in files, the rules every change must follow, and views. Cliquet checks each change and keeps every version.

- **One Cliquet account for the whole family.** The owner makes an API token in Cliquet's console and adds Cliquet's endpoint, `https://<server>/me/mcp`, on the connectors page, with the header `Authorization` and the key `Bearer cliquet_…` (typing a key needs `CONNECTOR_KEY`). Then they switch The family's apps service on its card. Everyone acts as that account, so every app is the family's, and nobody else signs in to Cliquet. When the account may build apps, the same endpoint has the builder's tools, which a conversation has only once it makes an app (below); its card says whether it may.
- **Mamilou uses an app without being asked.** Every conversation's prompt lists the family's apps by name and description, as Mamilou last read them from Cliquet: when the Apps page opens, after the builder publishes, and at night. She reads and changes an app by herself, through Cliquet's own tools (a short program over the app's functions, run with `execute`), and says what she changed.
- **Who asked is kept with every change**: the app adds the name of the person she is answering to each program, as its remark in Cliquet's history, whatever the model says.
- **Each call shows as a step** named after the app. A change Cliquet refuses comes back with its reasons; when Cliquet cannot be reached, she says so, and writes no note in the app's place.
- **Notes or an app.** A note is text someone reads; an app is lines with fields that are added, ticked, counted or dated, and kept going. A list that stands alone is an app, and boxes inside a text stay in their note. Privacy comes first: every app is everyone's, its name included, so a list someone in the family must not see, such as presents, stays in the asker's own note. Without the family's apps service, notes work as before.
- **She makes an app** when someone starts something of that kind and none fits, and says so: a skill brings the builder's tools into the conversation while the family's apps service is on there, and she reads Cliquet's guides and examples, checks the app, publishes it and adds its first lines. A new version of an app that holds data waits on a card. In a scheduled run she only proposes one. Nothing private goes in an app: every app is listed for everyone.
- **Seeing an app.** A screen is an extra: Mamilou answers in words, from the app's queries. When she shows one, a chip in her answer opens it in the panel, drawn by Cliquet's own screens' page in a frame, laid out afresh each time it opens, and again once Mamilou's answer is done when it changed its app's data, but never while someone is using it. Its buttons act at once, as the family's account; Cliquet's history does not say who tapped.
- **The Apps page** (Apps in the sidebar, `/apps`) shows the family's apps as tiles, then the shares someone sent the family, each with Accept. `/apps/<owner>/<name>` opens one over the whole page: its screen alone, on the view the app opens on, whose own tabs and role switch are the app's; on a phone, it fills the screen under a thin bar that says App, whose × goes back to the Apps page, as a swipe to the right does; there, a swipe opens the sidebar as on every page without one above it. Each app's menu opens it in Cliquet, hides it from Mamilou (out of her prompt and the list, kept in Cliquet), or deletes it, after its name is typed again. There is no New app: Mamilou makes them.
- **Everywhere.** The apps are the family's things: a shared conversation and a scheduled run use them as a private conversation does, each change naming who asked (or the scheduled task it came from). Cliquet gives a caller one open transaction per app, so the family has one: when Mamilou finds one open, she lists its calls and asks before touching it.

### Tools

| With | Mamilou can |
|---|---|
| nothing | show pictures from [Wikimedia Commons](https://commons.wikimedia.org) in her answer, captioned and credited, as a grid or a carousel |
| an [Exa](https://exa.ai) key | search and read the web, mark each sentence with the page it rests on, and list the pages she read under her answer |
| a [Google Maps Platform](https://developers.google.com/maps/ai/grounding-lite) key | look up places, the weather and travel times, and show places and routes on a map |
| a Google service account | read the family's Google Calendar, and propose events to add, change or delete on a card you approve |
| a [Fly Sprites](https://sprites.dev) token | run commands and work on files on a Linux computer: read, convert and edit PDF, Word, Excel and PowerPoint files, photos and text, and hand back what she makes |

**Connectors.** The web, Google Maps, the family calendar and the services the owner adds are switches. Each person turns them on or off for their conversations in Settings, Connectors, and a conversation turns one on or off for itself in the composer's +, which a later choice in Settings does not undo. A conversation follows its owner's choices from its next message, a shared one too, where anyone who writes may switch one; a scheduled run starts with what its owner has that day. One without its key has its switch off and greyed out.

**The owner's catalog.** The owner manages the connectors on their own page, Settings, Manage the connectors (`/connectors`), with no deploy and no restart:

- **Add one** from a remote MCP server's public https address, with a key of the family's sent in a header, none, or each person's own sign-in. Mamilou reads the server once and shows what it lists and says, with a mode proposed for each tool and her tidying of the sentence the owner wrote; nothing is kept until the owner confirms. What they confirmed is what conversations are offered: the server is not listed again until they refresh its tools, which shows what changed. The family's apps service is the one exception (below).
- **Let each person sign in** to a server that is theirs, such as an app they use: the owner signs in first to read it, then each person presses Connect in Settings, Connectors, signs in with their own account, and their private conversations call it as them. It is never in a shared conversation. A server that does not let Mamilou register itself takes the client ID its owner gave. It needs `APP_URL` and `CONNECTOR_KEY`.
- **Set what everyone has until they choose**: each connector's default, the built-in ones' too.
- **Type a key** in place of the deployment's, for a built-in connector as for an added one. Keys are stored sealed with `CONNECTOR_KEY`; without it, only servers that take no key can be added.
- **Set each tool's mode**, Mamilou's own tools included, except the steps that wait on a card of their own (a calendar change, asking for a document, a schedule).
- **Mark the family's apps service**: a Cliquet endpoint with a key of the family's, whose apps then come with it (Apps, above), with its builder's tools for a conversation that makes an app. Unmarked, it is a connector like any other. Cliquet's tools start in modes of their own: running a program over an app, building an app's draft and publishing go without a card; accepting a share, deleting an app, sharing one and making a token or a webhook are never Mamilou's.
- **The family's apps service follows Cliquet's tools.** Cliquet changes its tools' words and adds tools from one version to the next, so Mamilou reads them again at each start, each night and when the Apps page opens. A tool keeps the mode it has, a new one starts in Cliquet's mode for it (Never for one Mamilou does not know, and for anything that hands out access), and one Cliquet dropped goes. The card says when they were last read and what the last change was; Refresh tools still shows them for review, and the owner's modes win.
- **After Cliquet's change to one endpoint**, an older catalog needs one step from the owner: removing the builder's connector (`/builder/mcp`), which Cliquet no longer serves. The endpoint's card takes in its new tools by itself.

**Steps that ask first.** Each tool has a mode, which the owner sets: Always, the default; Ask, a card for every call; auto, as reading a web page starts, since Mamilou chose its address; or Never, not offered at all. An added server's tool starts as the owner confirmed it: one the server says only reads on Always, unless it takes an address, one it says destroys on Ask, any other on auto.

- **A step on Ask** waits on a card that shows what it would send, which anyone writing in the conversation answers: once, for the rest of the conversation, or no. The panel lists what was allowed for the conversation, to take it back.
- **A step on auto** is judged first, by one request to a model (`GUARD_MODEL`, or the chat's) that reads your messages and the call, never the pages or files the conversation brought in. It lets the call go, blocks it with a reason Mamilou reads, or asks you on a card that allows that call only. A page address taken as it is from an earlier search result goes without a judge. When the judge does not answer in time, the call asks you; it never goes by default.

Files attached to a message (picked, dropped or pasted, up to 25 MB each) go to that computer. Without a Sprite, only text short enough for the message can be attached. For the four kinds of office file she follows her [skills](./skills); another skill describes Mamilou herself, which she reads to explain how the app works, and another makes the family's apps.

### On a phone

- **It installs to the home screen.** Offline, it keeps what you were typing, shows its own offline page, and comes back by itself. Whenever Mamilou cannot be reached, a notice at the top says so until she answers again; coming back to the foreground, the app first gives the connection a few seconds to wake.
- **Notifications** (turned on in Settings, per device) say when Mamilou answers, waits for you or could not answer while you were elsewhere. On an iPhone or iPad, only once Mamilou is on the Home Screen.

### People

- **The sidebar's foot** shows who is signed in; a tap anywhere on it opens Settings, whose sections (You, Appearance, Notifications, Connectors) are tabs on a wide screen and, on a phone, follow one another on a full-screen sheet, each setting a row with its control at the end. In You, each person sets the name and picture the family sees, and signs out on a shared device.
- **Sharing a conversation** gives it to the family, who read it from the start and write in it, each message under its writer's name. Its owner can make it private again or delete it.
- **A project or a note given to the family** is everyone's for good: a project with its documents and all its conversations.

## Design choices

- **One family, people from Cloudflare Access.** No login, password or user table: whoever Access lets in is family, known by the address they signed in with, which the app checks on every request. Locally, without Access, every request is the owner's.
- **Durable by construction.** Every message, model turn and tool call is written to SQLite, so a restart or a crash resumes a run instead of losing it. A crash loses at most the last second of an answer still streaming.
- **Commands run off-box.** The app's process holds the API keys and the database, so `bash`, `read`, `write` and `edit` run in a Fly Sprite instead: a separate VM with no key, no database and no network. Each conversation has its own Unix user and directory there.
- **Server-rendered.** The server sends HTML, and a live answer arrives as HTML snapshots over one stream. No frontend framework, no client state to lose.

## How it's built

- **One Node process.** [Hono](https://hono.dev) serves pages written in Hono JSX, styled with [Basecoat](https://basecoatui.com) and Tailwind, and kept live with [htmx](https://htmx.org) and server-sent events.
- **The assistant** runs on [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable), which keeps conversations in one SQLite file and calls models through pi-ai ([Fireworks](https://fireworks.ai) in practice).
- **Its tools:** Exa's MCP server for the web, Google's Maps Grounding Lite MCP server for places, weather and routes, the Calendar API as a service account, Wikimedia Commons' API for pictures, and a Sprite through [`@flydotio/pi-durable-sprites`](https://github.com/superfly/pi-durable-sprites) for the shell. Its skills are folders in [`skills/`](./skills), in the [Agent Skills](https://agentskills.io/specification) format.
- **Hosting:** one [Fly.io](https://fly.io) Machine with no public IP, reached through a Cloudflare Tunnel and guarded by Cloudflare Access. The image is `docker/Dockerfile`; a deployment keeps its settings and secrets in a repository of its own.

## Try it

Requires Node 24 or later.

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:8080. Without configuration the app runs a fake model that thinks briefly, streams Markdown and calls a tool, so you can try the interface with no API key and no cost.

- **Two people locally:** open the app on `localhost` and on `marie.localhost`. Any `<name>.localhost` is the person `<name>@localhost`, in a browser that sends those names to your machine, as Chrome does.
- **Start over:** stop the app and delete `./data`.
- **The real services:** set the variables below in the app's environment. For the shell, `scripts/sprite.sh new` makes a throwaway Sprite to name in `SPRITE_NAME`, with the `sprite` CLI logged in; the script's header says how Sprites are made and checked.

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `ASSISTANT_NAME` | `Mamilou` | What the family calls the assistant, in the interface, the installed app's name, notifications and her prompt: up to 40 letters, digits, spaces and the marks a name has. French copy writes it after « de » and « à », so a name that starts with a vowel reads « de Amélie » |
| `MODEL` | `faux/faux-1` | The model, as `fireworks/<model-id>` from the pinned `pi-ai` catalog; `faux/faux-1` is the local fake |
| `GUARD_MODEL` | `MODEL` | The model that judges each call of a tool on auto mode, as `MODEL` is written: a stronger one than the chat's may be worth it |
| `CONNECTOR_KEY` | — | 32 bytes, base64 (`openssl rand -base64 32`): the keys the owner types in the catalog, and each person's sign-ins, are sealed with it. Without it none can be typed or made; losing it loses them all |
| `APP_URL` | — | The app's own https address, such as `https://mamilou.example.com` (`http://127.0.0.1:<port>` locally): where a connector's sign-in comes back. Without it no connector takes each person's sign-in |
| `THINKING_LEVEL` | `max` | `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`; pi-ai lowers it to what the model offers, and anything else stops the start |
| `FIREWORKS_API_KEY` | — | Required when `MODEL` is a Fireworks model |
| `EXA_API_KEY` | — | Exa's MCP server: the web tools |
| `GOOGLE_MAPS_API_KEY` | — | Google's Maps Grounding Lite MCP server: places, weather and routes ([how to make it](#the-google-keys)) |
| `GOOGLE_MAPS_EMBED_KEY` | — | The Maps Embed key maps are drawn with. It reaches the browser: restrict it to that API and the app's domain |
| `GOOGLE_CALENDAR_KEY` | — | A Google service account's JSON key, on one line: the family calendar ([how to make it](#the-google-keys)) |
| `GOOGLE_CALENDAR_ID` | — | Required with `GOOGLE_CALENDAR_KEY`: the calendar's ID, shared with the service account with "Make changes to events" |
| `SPRITES_TOKEN` | — | Fly Sprites token: `bash`, `read`, `write` and `edit` in a Sprite |
| `SPRITE_NAME` | — | Required with `SPRITES_TOKEN`: this database's own Sprite, created if missing. Never share one between two databases, a restored backup included |
| `PORT` | `8080` | Port to listen on |
| `HOST` | `127.0.0.1` | Interface to listen on; `0.0.0.0` to reach it from another device |
| `DATA_DIR` | `data/` in the app folder | The SQLite database (`app.sqlite`) and the stored files (`files/`); a relative path is read from the current directory |
| `TZ` | `Europe/Paris` | The time zone of the clock tool, the sidebar's days and the scheduled tasks |
| `ACCESS_TEAM` | — | The Cloudflare Access team, the start of `<team>.cloudflareaccess.com`. With `ACCESS_AUD`, each request is the person Access's signed token names, and one without a token is refused |
| `ACCESS_AUD` | — | The Access application's Application Audience (AUD) tag; set with `ACCESS_TEAM` or not at all |
| `OWNER_EMAIL` | `me@localhost` | The owner's address, as Access gives it: whose every request is without Access, and whose are the things from before Mamilou knew people. Required with Access. Also the contact Wikimedia's policy asks for (without it Commons allows 10 requests a minute instead of 200). Printable ASCII with one `@` and no parentheses, or the start stops |

A change to `MODEL` or `THINKING_LEVEL` applies to every conversation at the next start.

### The Google keys

**Maps.** `GOOGLE_MAPS_API_KEY`: in a Google Cloud project with billing, enable the Maps Grounding Lite API (`mapstools.googleapis.com`), then create an API key restricted to it. Each search, weather or route request is billed. Google allows Maps results only with a model provider that neither stores them nor trains on them: check the model's terms first.

`GOOGLE_MAPS_EMBED_KEY` reaches the browser, in each map's URL: make it a key of its own, restricted to the Maps Embed API (`maps-embed-backend.googleapis.com`) and to the app's website, plus `http://127.0.0.1:<port>` for a local instance on a fixed `PORT`. Embed requests are free.

**The family calendar.** The app reaches the Calendar API as a service account (`src/agent/google-calendar.ts`), because Google's Calendar MCP server takes only a person's sign-in. The account sees only the calendars shared with it, and Google lets it invite nobody.

1. In a Google Cloud project of your own, enable the **Google Calendar API** (`calendar-json.googleapis.com`).
2. **IAM & Admin → Service accounts → Create service account**, with no role, then **Keys → Add key → JSON**. Keep the file outside the repository: `.gitignore` and `.dockerignore` refuse `key.json` and Google's `<project>-<12 hex>.json` names in case.
3. In Google Calendar, as the calendar's owner: **Settings → the calendar → Share with specific people**, and add the service account's address with **Make changes to events**.
4. `GOOGLE_CALENDAR_ID` is the calendar's ID, under **Integrate calendar**, and `GOOGLE_CALENDAR_KEY` the key on one line (`jq -c . key.json`). Then delete the file.

The key never expires. Whoever has it can read and change that calendar, and nothing else, until it is deleted in the Cloud console.

## Trust model

The app is built for one family, on a trusted network or behind Cloudflare Access.

- **Access says who someone is; the app says what they read.**
  - Behind Access, every request carries Access's signed token, which the app checks (team's keys, AUD tag, expiry) before reading the person's address from it. It never trusts an unsigned header, so a request that reached it another way, from another Machine on the Fly network, is refused.
  - Without Access everyone is the owner, and `<name>.localhost` is anyone's to type: keep it on `127.0.0.1` unless you trust the network (`HOST=0.0.0.0` opens it to everyone on it).
- **What a person keeps is theirs, and the family's is everyone's.**
  - Another person's private conversation, note, project or document answers as if it did not exist, to the page and the model alike.
  - A conversation's prompt and tools reach only what everyone who can read it may see: a shared conversation sees the family's things and none of anyone's own.
  - Sharing is always a person's act on a page, which asks first, never the model's. Sharing a conversation shows all of it.
  - Family is read by everyone, so Mamilou keeps a surprise or a present in a person's own note.
  - Privacy between people holds against a mistake or a curious look, not against someone with the Fly or Cloudflare account, who can read the database.
- **Model output, web pages and files are untrusted.**
  - Markdown renders without raw HTML. A strict Content Security Policy loads only the app's own scripts and images. Writes need htmx's `HX-Request` header, which another site cannot send.
  - A stored file's type comes from its bytes. Only PNG, JPEG, GIF and WebP open in the page, under a sandbox; everything else, HTML and SVG included, only downloads. Text, Markdown, CSV and JSON are rendered by the server like an answer.
  - Pictures from Commons are fetched by the server and served by the app, so the page loads no image from elsewhere.
  - A hostile page or file can try to steer the model. Its commands then run in the Sprite, which holds no key and no database, and has no network. Web tools stay on beside attachments, so a document could still lead the model to put its contents in a search.
- **Conversations are apart, not on separate machines.**
  - In the Sprite, each conversation's commands run as its own user, in its own directory, network, process list and `/tmp`, with no way to gain privileges and no view of the Sprite's own API.
  - A kernel exploit could still reach the other conversations' files, never the keys or the database.
  - A conversation's working files in the Sprite last until it is deleted, and are not backed up. Its attachments and the files handed back are stored beside the database, and backed up with it.
- **Notes reach every conversation.**
  - Family, and the title and summary of every note a conversation's readers may see, are in its prompt. A page that got Mamilou to save something would steer later conversations too.
  - She is told to keep only what you said, and to save what comes from a page or a file only when you ask. Each save shows as a step, and the Notes page shows which conversation made each change.
  - Nothing she does to a note is lost for good: archiving, merging and the trash keep it, earlier versions can be restored, and only you delete a note for good.
- **The documents are offered to every conversation, and read only where you allow it.**
  - Every prompt holds the family documents' index: each file's name and Mamilou's sentence about what it is, never what it says.
  - A file's content reaches a conversation only once you allow it there, on a card the app shows, which says when the conversation has used web tools. The app, never the model, lists what you allowed.
  - A project's conversations read all its files without asking: keep in a project only what all of its conversations may see.
- **A step on Ask goes only once someone allows it.** The app holds the call and records the answer from the card, never from the model, and only in that conversation. It lowers what a page that steered Mamilou can send out; a search query or a map lookup still goes without asking.
- **Auto mode lowers the odds, and does not close the door.** Its judge reads only your own words and the call, so a page cannot talk to it directly, and it mostly blocks what it doubts. But a call that looks like what you asked for can still carry something out, data hidden in a subdomain for one, and it costs one request per judged call.
- **The owner decides what the family's conversations reach.**
  - An added connector sees what the model sends it: adding one opens a way out for what a conversation holds. The owner reads what the server lists and says before anything is kept, and the guard judges each call of a tool on auto.
  - Its address must be a public https host, checked again against every address its name resolves to at each connection, so a server cannot be one on the deployment's private network; a redirect is never followed.
  - The server's words in the prompt are what the owner read and confirmed, cleaned of what a reader cannot see and capped, never what it says later, except the family's apps service's: its tools and guidance follow what Cliquet lists, cleaned and capped the same way, with the owner's modes kept and a tool Mamilou does not know on Never until the owner changes it. Its key goes only in the header the owner named, to that address, never to the model or a page.
  - A key typed in the catalog is in the database, sealed with `CONNECTOR_KEY`, a secret of the deployment: a backup alone cannot use it. Someone with the Fly account can read both.
- **The app holds each person's sign-ins to the connectors they connected.**
  - What a sign-in gives (its tokens) is stored per person and connector, sealed with `CONNECTOR_KEY`, and goes only to that connector's server and the authorization server it names, both public https, never to the model, a page or the log. Disconnect forgets it, and revokes it at the server when the server offers that.
  - The sign-in comes back to `APP_URL`, set in the deployment, never an address read from a request. Its state is bound to the person who started it, used once and only within ten minutes. It signs nobody in to Mamilou: Access still says who every request is.
  - A connector a person signed in to is in their private conversations only, and a scheduled run of theirs: a shared conversation has none, so nobody acts as another person.
- **The family's apps are a second place that holds the family's things.**
  - They are the family's, so every conversation reaches them, a shared one and a scheduled run included, as it reaches Family.
  - They live in the family's apps service, outside the app's database and its backups. One token, the family's Cliquet account's, which the owner typed and the app keeps sealed with `CONNECTOR_KEY`, reaches all of them: whoever holds it reads and changes every app the family has.
  - An app's words are untrusted, as a page's are: its author wrote its description and instructions, and anyone who writes in it, its data. The descriptions are in every prompt, cleaned of what a reader cannot see and cut; the instructions come only in the answer of opening the app, never in the prompt.
  - A program goes through without a card, unless the owner set Cliquet's `execute` to Ask: Cliquet checks each change against the app's rules and keeps every version, so one can be undone there. Every program carries the name of the person Mamilou answered as its remark, which the app adds, never the model.
  - Making an app is the model's, and a new version of an app that holds data always waits on a card. Accepting a share and deleting an app are a person's, on the Apps page: their tools are on Never. A share from outside shows only its name, owner and role until then, so a stranger's words reach no prompt.
  - A screen's page is code from the Cliquet server. The app reads it once, refuses one that loads anything from elsewhere (its screens then show as a link to Cliquet's own page), and serves it itself under a policy that runs only its own inline scripts and styles and lets it fetch nothing. It runs in a frame with no origin (`sandbox="allow-scripts allow-forms"`): it reaches neither the app's pages nor its cookies, nor the network through anything the policy governs (a browser's WebRTC is outside any page's policy). A frame that navigates away is taken down and gets nothing more of the screen; the page's frames may load only the app's own addresses, and Google's map with a Maps key. The page's module answers only what a screen needs: the page's look, its data, its height, and its buttons' calls of its own app.
  - A tap on a screen is the person's own act: it goes at once, as the family's account, with no mode and no card; Cliquet's history does not say who tapped. A screen's data is never kept in the transcript, which keeps the app, the screen and its arguments.
- **A connector turned off is out of the conversation.** Its tools leave the next request and the prompt no longer mentions them, so a conversation about a private document with the web off has no web tool to send it with. The calls made before stay in the transcript.
- **The calendar is read freely and changed only on a card.**
  - Mamilou reads it whenever a question needs it, so a hostile page in the same conversation could lead her to put events in a search.
  - Each change is a card that shows the event before and after. The app writes it when you approve, without notifying anyone, and only if the event did not change meanwhile.
  - The key is a service account's: it sees only the calendars shared with it, and Google lets it invite no one.
- **Scheduled tasks run with nobody watching.**
  - The model writes a schedule's prompt, but only your approval sets it up, on a card that shows all of it.
  - A run sees what its audience may see. It can still be steered by a page it reads; what it would change, the calendar or a document to read, still waits on a card.
- **Notifications cross the push services, sealed.**
  - A device hands the app an address at its browser's push service (Apple's, Google's, Mozilla's or Microsoft's; the app sends nowhere else) and a key. Each notification is encrypted for that device: the push service sees when one goes, not what it says.
  - The device shows the conversation's title and the answer's first line, on the lock screen too unless the phone hides previews.
  - Only the message's writer is notified (for a scheduled run, its person or the family), and never while one of their pages shows the conversation.
- **Outside services.**
  - The app calls the model provider and Wikimedia Commons, and, when their keys are set, Exa, Google Maps, Google Calendar and Fly Sprites, and the servers the owner added. Behind Access, it also fetches Access's signing keys from the team's Cloudflare address, and it sends notifications to the devices' push services (above).
  - Wikimedia sees the server's address, its searches and `OWNER_EMAIL`, never the reader's address.
  - A map is Google's frame in the page: loading it tells Google the reader's IP address and the app's domain, with the reader's own Google cookies.
  - The family's apps service is called by the server alone, with the family's token: a screen's frame is served by the app and loads nothing from Cliquet or anywhere else, so Cliquet never sees a reader's address.
  - Google's terms for Maps Grounding Lite allow it only with a model provider that neither stores Maps results nor trains on them, and ask each answer that uses them to cite Google Maps: Mamilou is told to.
  - The app's only cookies remember the language and the theme.

## Licence

Mamilou is under the [GNU Affero General Public License v3.0 only](LICENSE). Whoever runs a modified Mamilou for others must offer them its source.

- **Vendored libraries** keep their own licences: Basecoat (MIT), htmx and idiomorph (0BSD), PDF.js (Apache 2.0), and the fonts Inter and Bricolage Grotesque (SIL Open Font License 1.1), copied with their licence files from `node_modules` into `public/vendor/` by `scripts/copy-vendor.mjs`.
- **The icons** are Lucide's (ISC), some of them from Feather (MIT): their licence is [`src/ui/icons.LICENSE`](src/ui/icons.LICENSE).

The name Mamilou and its logo are not licensed.

## Status

A personal project, mostly written with coding agents following [AGENTS.md](./AGENTS.md). Pi Durable is experimental, so the app pins exact versions of it.

Running your own is not simple yet. It runs locally with a faux model, as [Try it](#try-it) shows. For a family, you deploy the image yourself, behind Cloudflare Access, with the settings above: there is no guide for it yet ([#22](https://github.com/etiennecrb/mamilou/issues/22)).

## Further reading

- [AGENTS.md](./AGENTS.md): working on the code: setup, commands and conventions, for agents and people alike
- [ARCHITECTURE.md](./ARCHITECTURE.md): the main architectural decisions, each with its reason
- [CONTRIBUTING.md](./CONTRIBUTING.md) and [SECURITY.md](./SECURITY.md): issues, pull requests, and how to report a vulnerability
- The [issues](https://github.com/etiennecrb/mamilou/issues): the work, planned and under way
