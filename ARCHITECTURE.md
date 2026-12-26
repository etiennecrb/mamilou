# Architecture

The main architectural decisions behind Mamilou, each with its reason. They change rarely. How each one is carried out, with the services used today, is in the code and its tests.

## One family, one process

- **One process, one database.** Mamilou serves the few people of one family. One process on one SQLite file is enough, so there is no queue, no cache and no second server to run or understand.
- **One writer.** The database and the agent runtime assume one owning process: never two instances on one database.
- **Pages are rendered on the server,** and kept live by sending whole HTML snapshots, never deltas. Client code stays small and progressive, so there is no client state to lose.
- **A page says what it shows, and gets what it lacks.** Each part of a page, and each block of a transcript, goes by an ETag, the hash of its HTML. A page names those it has as it connects, and a snapshot names, rather than draws, what the page has already. So an update costs a phone what changed, not the length of the conversation, and a phone that slept catches up without loading the page again. A conversation's page opens on its last turns, with the places of those before, which it then lacks: its stream brings them a piece at a time, so a conversation opens as fast however long it is. A part therefore says nothing of what is around it: which row is open, or what waits for an answer to end, the page marks itself. Each stream is compressed by one compressor for its whole life, so what is sent again costs little on the wire too.
- **Going from page to page, the page stays and its view changes.** The server still draws each page whole, so a browser can load any of them by itself, and does wherever the page cannot take its place: without the Navigation API, for an answer that is no page, for another person, or for another build, unless that would lose something unfinished. What loading a page would end thus goes on: an answer read aloud, a message or a file on its way, an open dialog. The few views left last are kept some minutes, so Back shows one at once as it was left, and the pages of the first conversations of the list are asked for ahead, so one opens at once too, on a slow network or with none: its stream then brings what it missed. Both are held in the page's memory, never on the device, and only while the reader is signed in.

## Durability

- **The agent runtime owns storage.** Every step of a conversation is committed before it is shown, so a restart resumes a run instead of losing it. Waiting, queuing and work at a set time are the runtime's durable work, never a timer or a second queue beside it.
- **State lives in the runtime's documents, never in an index of the app's own.** An index beside them would drift from the transcript.
- **Conversations are append-only.** Resume, versions and compaction rebuild from the transcript, so a deletion only marks a conversation until the next start erases it.
- **What is stored is named after the feature that owns it.** Each feature is one extension of the runtime, and every document, message and task starts with that extension's name, then says what it holds: `notes.versions`, `routines.message`. So a name read in the database leads to its code, and features never take each other's. A feature that gives a conversation nothing, or that this installation leaves out, still has its extension in the code. A test reads the source and refuses any other name.
- **Stored shapes change by migration.** A new shape is a new version that migrates the old one, never an edit of what is stored. Two changes were made another way, each once, by a step at the start. One gave everything stored its name of today, and today's word where an older one was inside. The other gave each extension what another kept for it, such as who allows a connector's tools, and one kind to the answers to cards from when each was a message, a kind for each card. No migration could: a document is found by its name, so no version of it renames it or shares it out, and a message or a request's id has no version at all. An older version of the app refuses the database since, so going back takes the copy made before the update.
- **What each model request costs is kept in the app's own documents, beside Pi Durable's `pi.usage`.** That record has no time and no person, and goes with its conversation, while the family's days and months must say who spent what, and when, after a conversation is erased. The app counts from `pi.usage`, so a response is charged once, and its records name no conversation.
- **A limit keeps an input from the model by writing it, never by sending it and stopping the run.** A capped message is stored as its entry without a model message, with a notice, in the commit that would have admitted it, so no run starts and nothing reaches the model, not even a title. Sent while a run goes on, it is queued instead, so it never lands between that run's steps, and judged on every way the run ends: by a hook when it answers or when a round of tools ends it, since Pi Durable starts the next run in the commit that ends this one, and, left queued by a failed run, before anything there starts another. A run that only waits on its cards counts as ended here: a capped message is stored at once, and the cards stay open. A conversation's ceiling is the one limit that stops a run: an `afterTools` hook ends it after the round that reached it, so a run stops only between requests, its tool calls all answered.

## Who sees what

- **Identity comes from an external system, never from the app.** On every request the app verifies Cloudflare Access's signed identity, or reads the header of a sign-in proxy, which it believes only on a connection from the proxy's own address. It holds no passwords and no sessions. Who may come in is that system's policy, and behind a proxy also the family's list. The way is chosen explicitly, never guessed.
- **What a person keeps is theirs.** Every thing has an owner, a person or the family. Routes reach the agent only as a person, and another person's things read as missing. Sharing is a person's act, never the model's.
- **A conversation sees only what all its readers may see,** so a shared conversation's prompt and tools hold only the family's things.

## The model and its tools

- **Model output is untrusted,** like every page and file it reads. Nothing it writes runs as script in the page, and what it stores loses what a reader cannot see.
- **The model proposes, a person decides.** The call of a tool with lasting effects waits on a card, in its turn, until a person answers. It then runs on what the app checked and the card showed, less what the person left out, never on what the model wrote. Each feature says how its own tools ask, one place holds their calls, and such a tool changes nothing without its mark that a person said yes.
- **A card waits in the runtime, not in the page.** The call sleeps in a turn still under way, so a restart keeps it, and nothing else of the turn goes on. Writing back instead closes the card, in the commit that sends the message, and the turn reads it. A turn acts for whoever started it and is charged to them, so another person's message is never read in it, not even a queued one that someone moves up: the turn ends there, once nothing else of it goes on, and the message starts one of its own. A turn that fails leaves its queue as it is, so the app starts that message then. What the person of the failed turn wrote starts nothing by itself: it goes after the next turn there.
- **Each tool has a mode,** and a call never goes by default: when a judge cannot decide, a person is asked.
- **Third-party services come in through MCP,** so their tools track the provider. A hand-written integration is the exception, kept only where no MCP server fits, and its credential reaches nothing else.
- **The tools of a service the owner added are found by search,** not sent at every request, so a server with many tools costs a conversation only the ones it uses. A found tool stays for the rest of the conversation. The built-in connectors' tools and the app's own are always sent, except the two that only a routine's run uses, which its conversation has until the run ends.
- **What the app adds to a call is what the model must not choose,** such as who is asking.
- **Keys stay out of the model's reach,** and out of any page or log.

## The sandbox

- **Commands run off-box,** in a sandbox with no network, no key and no database, never in the process that holds them: a Fly Sprite, or a throwaway container per conversation on the same machine's Docker, as the configuration picks. Without one there is no shell, never one on the host itself.
- **Each conversation is apart** from the others in the sandbox, and none can reach the sandbox's own controls.
- **One sandbox per database.** Conversation IDs start at 1 in every database, so two databases in one sandbox would open each other's files: the sandbox belongs to the first, and refuses the second.

## The code and this repository

- **Layers are one-way.** The server may import the agent and the UI; the agent knows nothing of HTTP; the UI reads only the agent's model and gets configuration as props. No module imports itself through others. A test follows every import.
- **An extension stands alone,** so that it can become a package, and another assistant can be built from it. It imports no other extension and nothing of the app, types included, and names none of their tools, messages or documents: it says what it needs in one type of its own, named for it (`NotesNeeds`), and the app gives it, checked by the compiler: nothing in it is optional, and nothing is cast to it. It may import Pi Durable, packages and `src/shared/`, which knows no extension. A test refuses a new tie: `test/ties.json`, which had those still to cut, is empty.
- **Configuration is the environment.** The image carries no configuration and no secret, so one image serves every deployment.
- **A deployment lives in a repository of its own,** with its settings and its secrets. Nothing deploys from this public repository.
- **Security and data guarantees are held by tests,** not by documents.
