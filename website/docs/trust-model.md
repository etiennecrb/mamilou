---
description: Each boundary of Mamilou in detail. Who sees what, what a command or a tool can reach, what goes out, and where each one stops.
icon: lucide/fence
---

# Trust model

Mamilou is built for one family, behind Cloudflare Access, behind a proxy that signs people in, or on a trusted network. Each section says what holds, then where it stops.

## Who someone is

`SIGN_IN` picks one way, and the app never guesses it: a variable of another way stops the start.

**Cloudflare Access.** Every request carries Access's signed token. The app checks its signature, audience and expiry before reading the person's address, and refuses a request without one, even from inside the Fly network. Access's policy decides who comes in, and the app keeps no list of its own: [removing a person](#when-someone-leaves) does not close the door.

**A proxy's header.** The app believes the header only on a connection whose own address, the socket's, is in `TRUSTED_PROXIES`. `X-Forwarded-For` and other headers never count. Every other request is refused. The address must be an email address, and the owner's or one in `FAMILY`: anyone else the proxy lets in, on a tailnet shared with friends say, gets a page that says they are not in this family, and nothing else but the app's static files, its styles, scripts and icons, which are no secret.

**Locally.** Every request is the owner's and `<name>.localhost` is anyone's to type. Keep it on `127.0.0.1` unless you trust the network.

**Limits.** The header is a claim, not a signature. Whoever can connect from a trusted address can be anyone, so the app must be reachable only through the proxy, and the proxy must replace or drop a header the client sent with the same name; Tailscale Serve does. With `TRUSTED_PROXIES=127.0.0.1`, any program on the machine can be anyone. So trust only the proxy that sets the header: never cloudflared's loopback, whose tunnel anyone may reach, nor Fly's private range, which every Machine of the organisation shares. With cloudflared beside the app, the Docker image allows only `SIGN_IN=access`; without it, the image refuses to start without `SIGN_IN`, since whoever reached its port would be the owner. With Tailscale, only `tailscale serve` sets the header: the app reached at its plain tailnet address names nobody, so keep it on loopback and trust only `127.0.0.1`. Locally, reaching the app is the only boundary.

## What each person sees

- Another person's private conversation, note, project or document answers as if it did not exist, to the page and to the model.
- A conversation's prompt and tools reach only what all its readers may see, so a shared conversation sees only the family's things.
- Sharing is a person's act on a page, never the model's. A note a private conversation started can also be given from its chip under the answer, by its owner only, after the same confirmation as on its page; the server checks the owner, the conversation and the note's revision again. Sharing a conversation shows all of it, and a project or note given to the family is everyone's for good, though a note's earlier versions stay its owner's. A scheduled task given to the family shows how its past runs went, not what they said in its owner's own conversations.
- What the family's usage costs is seen by the owner whole: the family's monthly totals, each person's and each day's, and what the people who left had spent, on one line with no name. Each person sees their own month's spend, and what the conversations they read cost. No one sees another person's conversations through it: the family's records name no conversation.

**Limits.** This holds against a mistake or a curious look, not against someone with the Fly or Cloudflare account, who can read the database. The Family note is read by everyone, so the assistant keeps a present or a surprise in a person's own note.

## When someone leaves

The owner removes a person on the usage page, after typing their address again. Only the owner can, and never themselves: a new `OWNER_EMAIL` hands the owner's things over instead. Nothing acts as the person after that, and what was theirs alone is gone.

- **Deleted, with no hand-over.** Their private conversations, as when a person deletes one of their own: gone from every list at once, and erased at the next start at the latest. Their notes and projects in any state, with every version and document, without passing through the trash; and, in a note they gave to the family, the versions saved while it was theirs, which only they could read. Their own scheduled tasks and their runs' lines; a run under way is stopped. Their devices for notifications, their picture, their cap, and the setting that kept them from making apps.
- **Their connections.** Their keys and sign-ins to connectors are forgotten, with a sign-in under way, their switches and the modes they set for themselves. Each sign-in is then revoked at its server, as Disconnect does.
- **Their account in Cliquet** is deleted with every app it owns, those they shared with the family included: the family loses those apps and their data, which no backup of the app holds. The apps of the `family` account stay, and that account is never deleted. The person's tokens are forgotten at once, and their apps leave everyone's list at once. When Cliquet does not answer, the deletion is tried again at each start and each night; until Cliquet confirms it, the app makes no account for that address and mints no token of that login. Cliquet keeps a deleted login for ever, so the same address, back later, gets another.
- **The owner's from then on.** A conversation the person started and shared with the family stays shared, with every message, and the owner becomes its owner. A family task the person was the last to change runs as the owner: its runs' conversations are the owner's, they use the owner's account in Cliquet, limited to the family's group, and the owner hears when one fails. A shared conversation whose latest turn the person paid is charged to the owner until someone else writes in it.
- **Kept.** The name the person gave themselves in Settings stays on what they shared, kept apart from the family's names; one who gave none keeps the name made from their address. Their address stays where a shared thing records who did what: their messages in shared conversations, a family note's history, a family document, who set a family task up and its past runs, who chose a model or allowed something in a shared conversation, and each day's record of requests, which no page reads. What they spent stays in the family's totals, this month's and the earlier ones, on one line for everyone who left, under no name.

The app bars nobody. Whoever the sign-in lets in is a person: the same address, signing in again, starts with nothing of before but that name, until they give one in Settings. That holds once the removal is over, normally a minute or two after what was under way for them has stopped: until then, what is made under that address goes too. A removal that fails on the way is tried again within minutes, and one still not over is finished at the next start or night. So take the person out of the sign-in first: out of Access's policy, or out of the proxy and `FAMILY`. With `SIGN_IN=header`, the app refuses to remove someone `FAMILY` still lists.

**Limits.** A sign-in is revoked only where its server names a revocation endpoint. One that fails is logged and not tried again, and a key the person typed has nothing to revoke: at the server, such a token or key works until it expires or is deleted there, though the app no longer holds it. While Cliquet has not confirmed the deletion, the account and its apps are still in Cliquet: the app lists them to nobody and mints no token of that login, but a call that names one of those the family had may still reach it. The files of the deleted conversations, notes and projects, and the picture, stay beside the database until the next start. What is erased is overwritten [as any deletion is](#notes-and-documents), and the backups made before still hold it. With Access, the app cannot tell whether the policy still lets the person in.

## Untrusted content

Model output, web pages, files and the family's apps' own words are all untrusted.

- Markdown renders without HTML, and a strict Content Security Policy loads only the app's own scripts and images. Pictures from Commons are fetched and served by the app.
- A file's type comes from its bytes. Pictures open in the page under a sandbox, text is rendered by the server like an answer, and HTML, SVG and anything unknown only download.
- Writes need a header another site cannot send.

**Limits.** A hostile page or file can still try to steer the model. What it can reach is set by the sections below. The live streams are compressed, so a snapshot's size depends on its text: someone who could both put text in a conversation, through a page the assistant reads for instance, and watch the size of a person's encrypted traffic could in principle guess some of what sits beside it. No key or token travels in a stream.

## The sandbox

Commands run in a sandbox with no key, no database and no network: a Fly Sprite, a separate VM, or a throwaway container per conversation on the machine's own Docker.

- In the Sprite, each conversation runs as its own Unix user, with its own directory, network, process list and `/tmp`, no way to gain privileges and no view of the Sprite's own controls.
- On Docker, each conversation's container runs as its own user, with no network, every capability dropped, no way to gain privileges, a read-only system, its own `/tmp` in memory, 1 GB of memory and no swap, two CPUs and 1,024 processes. Only its own folder is mounted, so it cannot even see another's. The container goes after a minute idle; the folder stays.

**Limits.** In the Sprite, a kernel exploit could reach the other conversations' files, never the keys or the database. On Docker, the containers share the machine's kernel with the app and everything else on it, so a kernel exploit reaches the whole machine, the keys and the database included. And the app holds Docker's socket, which is root on the machine unless Docker runs rootless: whoever takes over the app takes the machine. In the repository's `compose.yaml`, Cliquet's server holds the same socket for its own sandboxes, so whoever takes over either one takes the machine, the other's data and keys included. Rootless Docker narrows both to what its user runs. A conversation's working files in the sandbox are not backed up; its attachments and returned files are stored, and backed up, beside the database. A branch or a version of a conversation has a folder of its own: it starts with the returned files its history holds, put back from the stored copies, and none of the other working files.

## What leaves the app

Each tool has a mode. **Ask** waits on a card that shows what would be sent, and the app records the answer from the card, never from the model. **Auto** is judged by a guard model that reads only the people's own messages and the call, never the pages or files the conversation brought in. When the judge does not answer, a person is asked; a call never goes by default.

The owner sets each tool's mode. On a connector each person's, each person may make a tool stricter for themselves in Settings, from Always to Auto, Ask and Never, and the stricter of the owner's mode and theirs applies: the owner's is the most anyone has. It is read at each call, as the person the conversation acts as. Their Never refuses the call, and leaves the tool out of their conversations from their next message. Their modes stay when they disconnect, and go when the owner removes the connector, or the person. The modes of a family connector and of the built-in tools are the owner's alone.

A connector turned off leaves the conversation's tools and prompt entirely, so a conversation about a private document with the web off has no web tool to send it with. Calls made before stay in the transcript.

**Limits.** Web search and maps go without asking by default, so a document could lead the model to put its contents in a search. Auto lowers the odds without closing the door: a call that looks like what you asked can still carry data out, in a subdomain for instance.

## Notes and documents

Family, and the title and summary of every note a conversation may see, are in its prompt. The assistant's search of the notes' text reaches only the notes the conversation may see, archived ones and those in the trash only when asked. Its search of past conversations reaches only what people wrote in the conversations all its readers may see, as they are when it runs: their messages and the names of their files. Never the assistant's answers or the tools' results, a panel's message, a scheduled run's prompt, an answer on a card, or a message a limit withheld. The assistant is told to save what a person says or decides, and facts about the family's own things, such as a booking or an appointment, from a file a person attached; what comes from a page, a tool or a library document only when asked; and nothing from a page, a file or a tool into Family. Every save shows as a step, every note keeps its history, and only a person deletes a note for good.

Every prompt lists the family's documents by name and a one-sentence description of what each is, never what it says. A document's content reaches a conversation only once someone allows it there, on a card that says when the conversation has used web tools. The app, never the model, lists what was allowed. A project's conversations read all its files without asking.

Deleting a conversation forgets its number everywhere, by the next start at the latest, when its own content is erased too. What it wrote stays in the notes and their versions, in the documents and in the scheduled runs' lines, without saying which conversation it was, and a link to it becomes plain text. Most places stop naming it at once. The older copies the database keeps of notes, documents and schedules, and the record of a finished scheduled run, stop at the next start. A note, a document or a run written just after the deletion does not name it either. Two records keep it longer: the sandbox's list of conversations whose files it still has to remove, until it has, and the record of a scheduled run the app stopped in the middle of, until a later start erases a conversation.

What the app deletes for good, such as a note emptied from the trash or an erased conversation, is overwritten in the database file. SQLite's log beside it may still hold it until the log is reused, or emptied when the app stops.

**Limits.** A page, or a file a person attached, that got the assistant to save something in a note would steer later conversations too. Keep in a project only what all its conversations may see. A hostile page read in a conversation could lead the assistant to search past messages and put them in a web request: the web tools' mode is the check on that, not the search's.

## Connectors and keys

The owner adds each connector after reading what its server lists and says, and chooses whose it is:

- **The family's**, with one key of the family's or none. Every conversation reaches it, shared ones included.
- **Each person's**, which each person connects on their own: with their own sign-in, with their own key, or either way. It reaches only their private conversations and their own scheduled runs, and only once they connected it. A shared conversation, a family task's run included, is never offered it, and its calls there are refused.

Its address must be a public https host, checked against every address its name resolves to at each connection, and a redirect is never followed. A tool that hands out access to an account, such as an added Cliquet's `create_token` or `share_app`, is proposed on Never. A Cliquet switched on before as the family's apps service stays as an added connector of the family's, with those tools, its builder's, deleting an app and the uploads set to Never, since a family connector's tools go to every conversation. The prompt holds what the owner confirmed, never what the server says later, except for the family's apps, whose tools are listed again, cleaned and capped, with unknown tools on Never. They are listed at each start, each night, when the Apps page opens, and, at most once a minute, when a call names a tool the service no longer has; until a first listing works, again on their own, from every 2 seconds to every minute.

The keys the owner types, each person's own keys and each person's sign-ins are stored sealed with `CONNECTOR_KEY`. None reaches the model, a page or the log.

- **A key of the family's** goes only to its server, in the header the owner named.
- **A person's own key** goes only to its server, in the header the owner named, after the word the owner named, such as `Bearer`. The person types only the key, in Settings. It is sealed for them, and kept only once the server listed its tools with it: a key it refuses is not kept. It is read again at each call, so a new key, or a Disconnect, takes effect at the next call. One refusal does not cost it: when the server refuses a call with a 401, the key is read once more on a connection of its own, as when it was typed, and forgotten only if the server refuses it with a 401 there too; a Disconnect or a new key meanwhile stops this check at its next request. The assistant then reads that the person can type it again in Settings, which offers its field again, and their calls send nothing until they do. A key the server takes there, or that this check cannot tell, as when it gets a 403, fails or takes more than five seconds, is kept, and the person's next call begins a new session, in case the server lost theirs. A refusal with a 403, which may concern that call alone, or at a session's close, keeps the key with no check. Whenever it is kept, the assistant reads that it can try again, and, if it keeps failing, that the person can disconnect it and connect it again with a key that allows it. A key typed or a sign-in made meanwhile stays.
- **A sign-in's tokens** go only to its server and the authorization server it names. A sign-in returns to `APP_URL`, never to an address read from a request, and its state is bound to its person, used once and only within ten minutes. When the server refuses its token and nothing can renew it, the sign-in ends: its tokens are forgotten, the assistant reads that the person can connect it again in Settings, which offers Connect, and their calls send nothing until they do. A renewal that fails for now keeps the sign-in: the assistant reads that it can try again, and the next call asks for the renewal again.

A person has one connection to each connector each person's: a key they type replaces their sign-in, and a sign-in replaces their key. When the owner adds one, they read the server with their own key or sign-in, which becomes their own connection. A person's key or sign-in is used only in their private conversations and their own scheduled runs. Disconnect forgets it, and revokes a sign-in where the server allows.

**Limits.** An added connector sees what the model sends it: each one is a new way out. One each person's is a way out too, for what the model sends it in that person's conversations, with what their own account there may do. A person's stricter mode only narrows what the owner allows. Someone with the Fly account can read both the sealed keys, each person's included, and `CONNECTOR_KEY`.

## The family's apps

The family's apps live in the deployment's own Cliquet, outside the app's database and backups. Each person has an account there, until the owner [removes them](#when-someone-leaves), and the family has one, `family`, which owns the apps built in shared conversations. The family's apps are those shared with the group `family-group`, which everyone is in; the rest are each person's own, until they share one ([configuration](https://github.com/etiennecrb/mamilou/blob/main/docs/configuration.md#the-familys-apps)). The app offers no way to share an app with one person: an app is the family's or its owner's alone. The app makes the accounts and their tokens through Cliquet's embed API. Each token is kept sealed with `CONNECTOR_KEY`, for its account and scope alone, goes only to Cliquet, and never to the model, a page or the log. It is minted again only when none is kept or Cliquet refuses it.

The app, never the model, chooses the token each call goes with, from the conversation and, for the builder's tools that work on an app's draft, from the app the call names:

- in a private conversation, the person's own, which reaches their own apps and the family's;
- in a private conversation, the `family` account's for a call of the builder's on an app's draft (`build_app`, `preview_app`, `ask_for_data_file`, `upload_file`) that names an app that account owns, `family/<name>`, as its list read by the app says, so the app stays the family's; a `family/<name>` the family has no app of is refused before it reaches Cliquet;
- in a shared conversation, the token of the person whose message started the turn, limited to the family's group, so it reaches no one's private app;
- for a build in a shared conversation, the `family` account's, so the app is the family's;
- in a scheduled run, its owner's, limited to the family's group for a family task's run.

This gives no new reach: a person who may build could already change such an app from a shared conversation, and holds every role of its data. A new version of it that holds data still waits on a card. An app a person shared with the family stays theirs, since the `family` account owns none of it: it is deleted with their account when the owner removes them.

A tap on a screen acts as whoever taps it: limited to the family's group in a shared conversation, with their own token on the Apps page. A builder's panel acts as the `family` account where its build did, whether or not its conversation is shared since: in a shared conversation, and for one of the `family` account's apps in a private one. An upload goes through Cliquet's panel in the conversation: Cliquet has no page here, so there is no link to it, or to an app.

On the Apps page, only a person who may build deletes an app: one of their own, with their own token, or one of the `family` account's, as that account, once they typed its name again. The app refuses it to anyone else before it reaches Cliquet, which counts deleting as building, and offers them no Delete. Another person's app can only be hidden. To share one of their own apps with the family or stop, the app checks with their own token that the app is theirs, then changes the group itself through the embed API. Hiding an app from the assistant reaches no Cliquet: the app keeps that for the person alone, who sees the app folded on their Apps page, and leaves it out of their private conversations' prompt. An app hidden before each person had their own list, when hiding was for everyone, stays out of shared conversations' prompts too, until it is deleted, even once someone shows it again. The `family` account's apps are shared with the family under every role they declare, so everyone holds what that account holds; a person's own app goes to the family under one role, `member` or else the one with the fewest functions and views, which the confirmation names when the app has several.

The builder's calls go only for a person who may build, which the owner turns off per person on the usage page: the app refuses them before they reach Cliquet, and sets the account's rights there too, sending them again before its next call as that person, and at each start and each night, until Cliquet took them, so that Cliquet refuses them as well. Cliquet checks each change against the app's rules and keeps every version, and its history names the account that made it: the person, with their own token or one limited to the family's group, or `family` for a build in a shared conversation or a change to one of its apps from a private one. The remark beside each change says what changed, never who asked, except when an app is published as `family`: that remark ends with who asked, since the history names only `family` there. The model writes every remark, as its prompt asks, so none is a guarantee. A program over an app goes without a card unless the owner sets Cliquet's `execute` to Ask, but a new version of an app that holds data waits on one. Sharing an app with the family, deleting one and handing out access are never the assistant's.

An app's screen is code from the Cliquet server. The app refuses one that loads anything from elsewhere, serves it itself under a policy that lets it fetch nothing, and runs it in a sandboxed frame with no origin, so it reaches neither the app's pages nor its cookies. A browser's WebRTC is outside any page's policy.

A screen calls only its own app's relay. One of Cliquet's panels, the upload panel say, calls only the one tool it exists for, and only for the draft or the reference its request named; the tools Cliquet keeps for its screens alone, a token's or a preview's, stay out of reach. A panel in a conversation may send a message for the person, its "the file is in": it starts a turn, shown and read as the app's, never as the person's words, and auto mode's guard never counts it as what the person asked. Other screens send none.

With the deployment's own Cliquet (`CLIQUET_URL`), as `compose.yaml` runs it, the app holds `CLIQUET_EMBED_TOKEN`, the secret of Cliquet's embed API. It acts as anyone there: it makes and deletes accounts, mints a token for any of them, and decides who is in each group. The app sends it only to that address, and never to the model, a page or the log. Cliquet publishes no port and has no sign-in of its own: only the containers of the compose project's network reach it, and its embed API still asks for the secret.

**Limits.** Whoever holds the database and `CONNECTOR_KEY` opens every kept token, so acts as the family and as each person on the deployment's Cliquet. `CLIQUET_EMBED_TOKEN` alone, or taking over the app, is enough to act as anyone there. Whoever holds the `family` account's token reads and changes every app it owns. Anyone in the family who may build may have the assistant change one of them from any conversation, and may delete one, with its data, once they typed its name. The app knows a new version by the word `publish` in the program the assistant wrote: one that reached it without the word, as a hostile page could lead the assistant to write, would publish with no card. A tap on a screen changes the app at once, with no card. A panel's message wakes the assistant without the person typing anything.

## Calendar and scheduled tasks

The assistant reads the family calendar freely and changes it only through a card that shows the event before and after; the change is written only if the event did not change meanwhile. The key is a service account's, which sees only the calendars shared with it and can invite nobody.

A scheduled task is set up only once a person approves its card. A run sees what its audience may see, and what it would change still waits on a card.

**Limits.** A hostile page in the same conversation could lead the assistant to put calendar events in a search. A scheduled run can be steered by a page it reads.

## Notifications and outside services

Each notification is encrypted for its device: the browser's push service sees when one goes, not what it says. It also sees the server's address and `OWNER_EMAIL`, the contact each request names. The device shows the conversation's title and the answer's first line, on the lock screen too unless previews are hidden. Only the message's writer is notified (for a scheduled run, its person or the family), and never while one of their pages shows the conversation.

The app calls the model providers of `MODELS` and Wikimedia Commons, and, when their keys are set, Exa, Google Maps, Google Calendar, Fly Sprites, the connectors the owner added, and, with `SIGN_IN=access`, Access's signing keys. With `DOCKER_SOCKET` it calls the machine's own Docker, which never pulls an image. Wikimedia and Cliquet are called by the server alone and never see a reader's address; Wikimedia sees the server's, its searches and `OWNER_EMAIL`. A map is Google's frame in the page, which tells Google the reader's IP address and the app's domain, with the reader's own Google cookies. Google's terms allow Maps results only with model providers that neither store nor train on them: check each provider that sees them.

Each role's provider receives what that role sees. Each conversation goes to the provider of its entry, the `default` one unless a person picked another in the composer: it gets everything in that conversation, and the messages its search of past conversations finds in the others its readers may see. The `guard` one gets the person's messages and each judged call's arguments. The `light` one gets each conversation's first message, for its title; the steps a recap names, with their arguments and the start of their results; the files' excerpts and images; the project summaries and connector sentences; and the tools' descriptions. Maps results reach the provider of the conversation's entry and the `light` one, and the `guard` one when a call's arguments carry them.

Dictation and the cloud voice go through the server, and only when set. With `TRANSCRIPTION`, its provider receives each recording a person makes with the mic button, and sends back the text. With `SPEECH`, its provider receives the text of each answer read aloud, in pieces. The browser calls neither. The server keeps neither the audio nor the text past the request, and logs neither. Without `SPEECH`, read aloud uses only the voices that run on the device, so the text stays there.

The app's only cookies remember the language and the theme.

**Limits.** What the transcription and speech providers keep of the audio and the text, and whether they train on it, is up to their terms: [check them](https://github.com/etiennecrb/mamilou/blob/main/docs/configuration.md#dictation-and-read-aloud) before setting either. Over http to a private host, a recording crosses that network unencrypted. Whether a voice runs on the device is what the browser says of it.
