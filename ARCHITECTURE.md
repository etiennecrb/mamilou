# Architecture

The main architectural decisions behind Mamilou, each with its reason. How each one is carried out, with its limits, formats and edge cases, is in the code and its tests.

## What Mamilou is

- **One family, one process.** Mamilou is one Node process on one SQLite file, for the few people of one family. It needs no queue, no cache and no second Machine.
- **Pages are rendered on the server.** Hono JSX with Basecoat, kept live with htmx and server-sent events. Client JavaScript stays small and progressive, so there is no client state to lose.
- **The assistant's name is the family's.** The software is Mamilou; each family names its assistant with `ASSISTANT_NAME`, which the copy and the prompt read. A value stored under the old name keeps it, since renaming it needs a migration.

## Storage

- **Pi Durable owns storage.** Every message, turn and tool call is committed to SQLite before it is shown, so a restart resumes a run instead of losing it. Only an answer or a tool's output still streaming shows first, and is stored within about a second. Busy and queued behaviour is Pi Durable's, never a second queue.
- **One writer.** SQLite and Pi Durable assume one owning process: never two instances, two Machines or a second process on one database.
- **State is Pi Durable documents, never an index of the app's own.** What a conversation is lives in documents scoped to it, and what the family keeps in documents of the session. An index beside them would drift from the transcript.
- **Conversations are append-only while the app runs.** Resume, forks and compaction rebuild from the transcript, so deleting a thread only marks it, and the next start erases it before Pi Durable opens.
- **A fork is made in one commit.** It carries what its source decided, so a card is never acted on twice, and asking again is offered only when the answer changed nothing outside its conversation.
- **Stored shapes change by migration.** A new shape is a new version that migrates the old one, never an edit of what is stored.
- **Work at a set time is a clock,** a Pi Durable task that sleeps until it is due and commits its work with its next sleep. It outlives restarts and never runs twice, as a timer would not.

## Who sees what

- **Identity comes from Cloudflare Access, never from the app.** A request's person is the address in Access's signed token. There are no logins, sessions or passwords, and no list of who may come in: that is Access's policy.
- **What a person keeps is theirs.** A conversation, a note, a library or a schedule is its owner's, or the family's. Routes reach the agent only as a person, and another person's things read as missing. Sharing is a person's act, never the model's.
- **A conversation sees only what all its readers may see,** so a shared conversation's prompt and tools hold only the family's things.
- **Live updates are whole HTML snapshots,** rendered for the person at the other end of each stream, never deltas.

## Model output and tools

- **Model output is untrusted.** Markdown renders without HTML, images come only from the app, the page allows no inline script or style, and text that reaches a note or a name loses what a reader cannot see.
- **Tools run beside the keys and the database,** so a tool must not be steerable into reading or leaking a secret.
- **Third-party services come in through MCP,** so their tools track the provider. The family calendar is the exception: Google's MCP server takes only a person's sign-in, so the app calls the Calendar API as a service account, whose key goes nowhere else.
- **The model proposes, a person decides.** A calendar change, a schedule, reading a family document and a tool on Ask wait on a card, and the app acts on the card's answer, never on the model's arguments.
- **Each tool has a mode,** Always, Ask, Never or auto. On auto, a guard model judges the call from the person's own words, and anything but a clear verdict asks: a call never goes by default.
- **Connectors are the owner's catalog** of MCP servers, each added after a review of its tools. Every address is a public https host, fetched with every address checked and no redirect, and a typed key is sealed.
- **The family's apps live in an apps service, Cliquet today,** reached as the family's one account. The app knows the service by its tools, never its name, and adds to its calls only what the model must not choose, such as who is asking.

## The sandbox

- **Commands run off-box,** in one Fly Sprite with no network, never in the process that holds the keys.
- **Each conversation is a Unix user of its own,** started by a root-owned launcher in its own namespaces. The namespaces are the boundary, not hardening: the Sprite's own controls must stay out of every conversation's sight.
- **One Sprite per database.** Conversation IDs start at 1 in every database, so two on one Sprite would open each other's files. Every local instance gets a throwaway Sprite.
- **Programs are installed once, never at run time,** and skills are folders in the Agent Skills format, read at startup.

## The code and this repository

- **Layers are one-way.** The server may import the agent and the UI; the agent knows nothing of HTTP; the UI reads only the agent's model and gets configuration as props. A test follows every import.
- **Configuration is the environment.** The image carries no configuration and no secret, so one image serves every deployment.
- **A deployment lives in a repository of its own,** with its settings and its secrets. A public repository's workflow prints a step's variables in its log, so nothing here deploys.
- **Security and data guarantees are held by tests,** not by documents.
