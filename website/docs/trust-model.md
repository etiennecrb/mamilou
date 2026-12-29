---
description: Each boundary of Mamilou in detail. Who sees what, what a command or a tool can reach, what goes out, and where each one stops.
icon: lucide/fence
---

# Trust model

Each boundary that Mamilou keeps, then where it stops. [Security](security.md) is the short version.

Mamilou is made for one family, behind something that signs people in. On this page, **Mamilou** is the program that runs on your machine, and **the model** is the AI that answers. What Mamilou does holds whatever the model writes. Where the model is only told to do something, this page says so. **The administrator** is the person of [`OWNER_EMAIL`](settings.md#always).

## Who someone is

`SIGN_IN` says how people sign in. `compose.yaml` sets it from your [way in](install.md#2-prepare-the-way-in). Mamilou never guesses it, and doesn't start when it gets a setting of another way.

**With Cloudflare Access**, every request carries a token signed by Access. Mamilou checks its signature, its audience and its expiry before it reads the person's address, and refuses a request without one, wherever it comes from. Access's policy decides who comes in. Mamilou keeps no list of its own, so [removing a person](#when-someone-leaves) doesn't close the door.

**With a proxy**, such as Tailscale Serve, a header names the person. Mamilou believes it only on a connection that comes from an address in `TRUSTED_PROXIES`. It looks at the connection itself, never at `X-Forwarded-For` or another header, and refuses every other request. The header must hold an email address, the administrator's or one in `FAMILY`. Anyone else the proxy lets in, such as a friend on your tailnet, gets a page that says they aren't in this family, and nothing else but the interface's styles, scripts and icons, which are no secret.

**On a laptop, without `SIGN_IN`**, every request is the administrator's, and anyone can type `<name>.localhost` to be someone else. Keep it on `127.0.0.1`.

**Where it stops.** The header is a claim, not a signature. Whoever can connect from a trusted address can pass for anyone.

- Mamilou must be reachable only through the proxy, and the proxy must replace or drop a header of the same name that a client sent. Tailscale Serve does.
- Trust only the proxy that sets the header, never an address that others connect from too: cloudflared's, whose tunnel anyone may reach, or a private network that other machines share.
- With `TRUSTED_PROXIES=127.0.0.1`, any program on the machine can pass for anyone. With `compose.yaml`, that address is inside the network that Mamilou shares with the Tailscale container, out of reach of the machine's other programs.
- With Tailscale, only `tailscale serve` sets the header. Trust only `127.0.0.1`, where it connects from, never the tailnet's addresses, and listen [where nothing else connects](advanced.md#your-own-sign-in-proxy).
- With a Cloudflare tunnel, the Docker image allows only `SIGN_IN=access`. Without a tunnel, it refuses to start without `SIGN_IN`, since whoever reached its port would be the administrator.

## What each person sees

- Someone else's private conversation, note, project or document answers as if it didn't exist, to the page and to the model.
- A conversation reaches only what all its readers may see, so a shared one sees only the family's things.
- Sharing a conversation, a note or a project is a person's act on a page, never the model's. A note that a private conversation started can also be given from the chip under the answer, only by the note's owner, after the same question as on its page. Mamilou checks the owner, the conversation and the note's version again.
- A project or a note given to the family is everyone's for good. The note's versions from before stay its owner's.
- A scheduled task given to the family shows how its past runs went, not what they said in its owner's own conversations.
- The administrator sees what the family spends: each month, each day and each person, with the people who left on one line without a name. Each person sees their own month, and what the conversations they read cost. These records name no conversation.

**Where it stops.**

- This holds against a mistake or a curious look, not against whoever has the machine, who can read the database, or whoever has the account that signs people in.
- A shared conversation is read whole, from its start, with what its steps hold: the notes and the documents that the model opened there, and the messages that it found in other conversations, even private ones that its answers don't mention. The model keeps them too, so whoever writes there can ask it about them. This goes for each conversation that is shared, moved into a family project, or in a project given to the family.
- Everyone reads the Family note, and the model writes there by itself what helps in any conversation, such as an allergy, even from a private one. It is told to keep a present or a surprise in a person's own note. Nothing enforces it.

## When someone leaves

The administrator removes a person in **Family usage and limits**, after typing their address again. Nobody else can, and the administrator can't remove themselves: another address in `OWNER_EMAIL` [takes over their things](family.md#change-the-administrator) instead. After a removal, nothing acts as the person, and what was theirs alone is gone.

**Deleted**, and handed to nobody:

- Their private conversations: gone from every list at once, and [erased](#what-a-deletion-leaves) at the next start at the latest.
- Their notes and projects, in any state, with every version and document, without passing through the trash. In a note they gave to the family, the versions from before, which only they could read.
- Their own scheduled tasks, with the record of their runs. A run under way is stopped.
- Their devices for notifications, their picture, their monthly cap, and the setting that kept them from making apps.
- Their keys and sign-ins to connectors, a sign-in under way included, with their switches and their own modes. Each sign-in is then revoked at its server, as **Disconnect** does.
- Their account in Cliquet, with the apps that they didn't share. Its tokens are forgotten, and these apps leave every list, at once.

**The family's**, from then on: the apps that they shared, with their data and their history. Each one moves to the `family` account, which is never deleted, and keeps its name, or gets `-2`, `-3` and so on after it when the family already has one of that name. The family keeps [the role that it had](#sharing-hiding-and-deleting), and whoever may make apps can now change the app or delete it.

The person's account is deleted only right after Cliquet says that the family has no app of theirs any more. When Cliquet doesn't answer, or an app didn't move, all of it is tried again at each start and each night, and the family goes on using the apps. Until Cliquet confirms the deletion, Mamilou makes no account for that address, and no token of that one. Cliquet never gives a deleted login again, so the same address, back later, gets another.

**The administrator's**, from then on:

- A conversation that the person started and shared. It stays shared, with every message.
- A family task that they were the last to change. Its runs' conversations are the administrator's, it uses the administrator's account in Cliquet, limited to the family's apps, and the administrator hears when one fails.
- The cost of a shared conversation where they were the last to write, until someone else does.

**Kept:**

- Their name on what they shared: the one they gave themselves in **Settings**, or else the one made from their address.
- Their address, where a shared thing says who did what: their messages in shared conversations, a family note's history, a family document, a family task and its past runs, and who chose a model or allowed something in a shared conversation.
- Their login in Cliquet, in the history of each app that moved, which says who made each change. Mamilou also remembers the app's old name, so that old conversations still open it.
- What they spent, in the family's totals, on one line without a name for everyone who left. Each day's record of requests, which no page reads, keeps theirs without a name too: when, what for and what it cost.

**Mamilou bars nobody.** Whoever the sign-in lets in is a person. The same address, signing in again, starts with nothing from before but its name, until the person gives one in **Settings**. So take them out of the sign-in first: out of Access's policy, or out of the proxy and `FAMILY`. With a proxy, Mamilou refuses to remove someone whom `FAMILY` still lists.

A removal normally ends a minute or two after what was under way for the person has stopped. What is made under their address meanwhile goes too. One that fails is tried again within minutes, then at the next start or night.

**Where it stops.**

- A sign-in is revoked only where its server offers it, and one attempt that fails is logged, not tried again. A key that the person typed has nothing to revoke. At the server, both work until they expire or are deleted there, though Mamilou no longer has them.
- Until Cliquet confirms the deletion, the account is still there, with the apps that they didn't share. Mamilou lists those to nobody.
- The files of what was deleted, and the picture, stay beside the database until the next start. What is erased is overwritten [as any deletion is](#what-a-deletion-leaves), and the backups made before still hold it.
- With Access, Mamilou can't tell whether the policy still lets the person in.

## Untrusted content

What the model writes, web pages, files and the words of the family's apps are all untrusted.

- Markdown is shown without HTML, and a strict Content Security Policy loads only Mamilou's own scripts and images. Mamilou fetches the pictures of Wikimedia Commons and serves them itself.
- A file's type comes from its bytes. A picture opens in the page under a sandbox, text is shown like an answer, and HTML, SVG and anything unknown can only be downloaded.
- A change needs a header that another site can't send.

**Where it stops.** A hostile page or file can still try to steer the model. The next sections say what it can reach. Pages and their live updates are compressed, so their size depends on their text: someone who could both put text in a conversation, through a page that the model reads for instance, and watch the size of a person's encrypted traffic could in principle guess some of what is beside it. The only key that goes through them is the one that draws Google's maps, which any page with a map shows.

## The sandbox

The model's commands run in a sandbox without keys, database or network: a throwaway container for each conversation, on the machine's own Docker.

- Each container runs as a user of its own, with no network, no capability, no way to gain privileges, a read-only system and its own `/tmp` in memory. It has 1 GB of memory and no swap, two CPUs, and 1,024 processes.
- Only the conversation's own folder is mounted, so it can't even see another's.
- The container goes after a minute idle. The folder stays.

**Where it stops.**

- The containers share the machine's kernel with Mamilou and everything else on it. A kernel exploit reaches the whole machine, the keys and the database included.
- Mamilou holds Docker's socket, which is root on the machine unless [Docker runs rootless](advanced.md#rootless-docker). So does Cliquet's server, for its own containers. Whoever takes over either one takes the machine, with the other's data and keys. Rootless Docker narrows both to what its user runs.
- The files that a conversation is working on aren't backed up. The ones attached to it, and the ones it gave back, are: they are stored beside the database.
- A branch or a new version of a conversation has a folder of its own. It starts with the files that its history gave back, and none of the other working files.
- A folder is named after its conversation's number, and a restored database gives the same numbers again. So Mamilou empties a new conversation's folder before its first command: it never finds someone else's working files. But the folder of a conversation that the restore lost stays on the disk until its number is given again. That is why [the guide's restore](backup.md#restore) removes the folders too.

The commands can also run [away from this machine](advanced.md#commands-elsewhere), which changes some of this.

## What a tool may do

Each tool has a [mode](connectors.md#what-each-tool-may-do), which the administrator sets. **Always** lets each call go, and **Never** leaves the tool out. Between the two:

- **Ask** waits on a card that shows what would be sent. Mamilou takes the answer from the card, never from the model, and then sends what the card showed.
- **Auto** asks the [`guard`](models.md#the-models-line) model, which reads only what people wrote and the call, never the pages or the files that the conversation brought in. When it doesn't answer, a person is asked: the call never goes by default.

The built-in tools start on **Always**, apart from the one that opens a web page, on **Auto**. Three things have no mode, and always wait on a card of their own: a change to the calendar, a stored document to read, and a scheduled task to set up, change or delete. Once a person says yes, Mamilou does what the card showed, less what they left out. A new message closes the card, as a no does.

On a connector that each person connects, each person can make a tool stricter for themselves, from **Always** to **Auto**, **Ask** and **Never**. The stricter of the two modes applies, and it is read at each call. Their **Never** refuses the call, and leaves the tool out of their conversations from their next message. Their modes stay when they disconnect, and go when the administrator removes the connector or the person. The modes of a family connector and of the built-in tools are the administrator's alone.

A connector turned off in a conversation leaves it entirely. So a conversation about a private document, with the web off, has no web tool to send it with. The calls made before stay in it.

**Where it stops.** Web search, maps and the search for pictures go without asking unless the administrator changes it, so a document could lead the model to put its contents in a search. The search for pictures isn't a connector: it stays when the web is off in a conversation, and only the administrator can close it, for everyone. **Auto** lowers the odds without closing the door: a call that looks like what the person asked can still carry data out, in a web address for instance.

## Notes and documents

**Notes.** The Family note is in every conversation, with the title and the summary of each note that the conversation may see. A search of the notes reaches only those, and the archived ones and the trash only when asked.

**Past conversations.** A search of them reaches only what people wrote, and the names of their files, in the conversations that all the readers of this one may see at that moment. It leaves out the answers, the tools' results, what a panel wrote, a scheduled task's instructions, the answers on cards, and a message that a limit held back.

**What it saves.** The model is told what to save, and nothing enforces it:

- What a person says or decides, and facts about the family's own things, such as a booking, from a file that a person attached.
- What a page, a tool or a stored document says, only when asked.
- In the Family note, nothing from a page, a file or a tool.

Every save shows as a step, and a note keeps its last 20 versions. The model can also move a note to the trash, without a card. It is told to do so only when asked. A person can bring the note back for 30 days, then it is erased.

**Documents.** Every conversation sees the names of the family's documents, each with a sentence on what it is. The [`light`](models.md#the-models-line) model writes that sentence once a document is added, from its first 6,000 characters or a picture of its first page, and is told never to say what the document says. That reaches a conversation only once someone allows it there, on a card that also tells if the conversation has used web tools. Mamilou, never the model, lists what was allowed. A project's conversations read all its files without asking.

**Where it stops.** A page, or a file that a person attached, that got the model to save something in a note would steer later conversations too. Keep in a project only what all its conversations may see. A hostile page could also lead the model to search past messages and put them in a web request: the mode of the web tools is the check on that, not the search's.

### What a deletion leaves

- A deleted conversation is gone at once, and its content is erased at the next start at the latest. What it wrote stays in the notes and their versions, in the documents, and in the record of scheduled runs, without saying which conversation it was. A link to it becomes plain text.
- When a branch was made from it, all of it stays in the database, hidden, until the branch is deleted too.
- Its number is forgotten too, by the next start at the latest, but in two places: the list of folders that the sandbox still has to remove, and the record of a scheduled run that Mamilou stopped in the middle of. The record of a finished run then says which task it was of and when it ran, but neither what it was asked nor for whom.
- What is erased, such as a note emptied from the trash, is overwritten in the database file. SQLite's log beside it may still hold it until the log is reused, or until Mamilou stops.
- [Backups](backup.md) hold it until they are deleted too.

## Connectors and keys

The administrator adds each connector after reading what its server lists and says, and chooses whose it is:

- **The family's**, with one key or none. Every conversation reaches it, shared ones included.
- **Each person's**, which everyone connects with a sign-in or a key of their own. It reaches only their private conversations and their own scheduled tasks, and only once they connected it. A shared conversation, or the run of a family task, is never offered it, and a call there is refused.

**Its address** must be a public `https` host. Mamilou checks every address that the name leads to, at each connection, and never follows a redirect.

**Its tools** are described to the model as the administrator confirmed them, never as the server says later. The family's apps are the exception: Mamilou lists their tools again as Cliquet changes, cleans and shortens what they say, and starts one it doesn't know on **Never**.

Mamilou proposes **Never** for the tools that hand out access to an account, but it knows only Cliquet's. On another server, look for them yourself.

**The keys** typed in Mamilou and each person's sign-ins are stored sealed with `CONNECTOR_KEY`. None reaches the model, a page or the log.

- **A key of the family's** goes only to its server, in the header that the administrator named.
- **A person's own key** goes only to its server too, in the header and after the word that the administrator named. It is kept only once the server listed its tools with it, and read again at each call, so a new key or a **Disconnect** counts from the next one. If the server refuses it with a `401`, Mamilou tries it once more apart from the call, and forgets it only if it is refused there too. Nothing is then sent until the person types another in **Settings**.
- **A sign-in's tokens** go only to its server, and to the authorization server that it names. A sign-in comes back to `APP_URL`, never to an address read from a request. It belongs to the person who started it, works once, and must end within ten minutes. When the server refuses its token and nothing can renew it, the tokens are forgotten, and nothing is sent until the person connects again. A renewal that fails for now keeps them.

A person has one connection to each of these: a key replaces a sign-in, and a sign-in replaces a key. **Disconnect** forgets it, and revokes a sign-in where the server allows. The administrator reads the server with a key or a sign-in of their own, which becomes their own connection.

**Where it stops.** A connector sees what the model sends it, so each one is a new way out. One that each person connects is too, with what their own account there may do. A person's stricter mode only narrows what the administrator allows. Whoever has the machine can read both the sealed keys and `CONNECTOR_KEY`.

## The family's apps

The apps live in [Cliquet](advanced.md#the-apps-service), a second container with data of its own. Each person gets an account there when they first need one, until the administrator [removes them](#when-someone-leaves). One more, `family`, owns the apps made in shared conversations, and those that people who left had shared.

The family's apps are those shared with the group `family-group`, which everyone is in. The rest are each person's own, until they share one. An app is the family's or its owner's alone: Mamilou has no way to share one with a single person.

Mamilou makes the accounts and their tokens. Each token is stored sealed with `CONNECTOR_KEY`, for its account and its reach alone. It goes only to Cliquet, never to the model, a page or the log. A new one is made only when none is kept, or when Cliquet refuses it.

### Which account a call uses

Mamilou chooses it, never the model:

| Where | The account |
| --- | --- |
| In a private conversation | The person's own, which reaches their apps and the family's |
| In a private conversation, to change one of the `family` account's apps | `family`, so that the app stays the family's |
| In a shared conversation | The person who wrote the message, limited to the family's apps: nobody's private app |
| In a shared conversation, to make or change an app | `family`, so that the app is the family's |
| In a scheduled task | Its owner's. For a family task, limited to the family's apps |

- A call that names a `family` app which the family doesn't have is refused before it reaches Cliquet.
- Changing a family app from a private conversation gives nobody more than they had: whoever may make apps could already do it from a shared one.
- A tap on an app's screen acts as the person who taps: with their own account on the **Apps** page, and limited to the family's apps in a shared conversation.
- A panel that helps to make an app, such as the one that takes a file, acts as the account that makes the app.

### Sharing, hiding and deleting

- **Sharing** an app, or stopping, is its owner's. Mamilou checks with their own account that the app is theirs. The family gets one role in it: `member` if the app has it, or else the one that can do the least. When the app has several, the question says which. With **Share the apps Mamilou makes for me**, off at first, an app that the model makes for them is shared when it is first published.
- **When a new version takes away the family's role**, the family can't open the app until its owner stops sharing it and shares it again: another role could show more than the family saw. An app that came from someone who left opens again with a version that has a role for the family, a new one or the one it had. An app that had no roles when it was shared showed the family everything, so Mamilou shares it again by itself once it gets some, under a role chosen the same way.
- **The `family` account's apps** are shared under every role they have, so everyone can do whatever they allow. In one that came from someone who left, the family keeps the role it had, and gets those that the app is given later. Mamilou never shares the others, though whoever may make apps can change the app to show what they do.
- **Deleting** takes someone who may make apps, and the app's name typed again. They can delete their own apps and the `family` account's. Another person's app can only be hidden.
- **Hiding** is for the person alone. The app is folded on their **Apps** page, and the model is no longer told of it in their private conversations. It could still find it, by listing the apps.
- An app that a person shared stays theirs. When they are removed, it becomes the `family` account's.

### Making and changing an app

- Only someone who may make apps can, which the administrator turns off for a person in **Family usage and limits**. Mamilou refuses the call before it reaches Cliquet, and has Cliquet refuse it too.
- A new version of an app that holds data waits on a card. A program that only uses an app doesn't, unless the administrator sets the tool that runs it, Cliquet's `execute`, to **Ask**.
- Cliquet checks each change against the app's rules, and keeps every version. Its history names the account that made it. A version published as `family` ends its remark with who asked. The model writes the remarks, so none is a proof.
- The tools that share an app, delete one or hand out access start on **Never**. On another mode, which only the administrator can set, the model can use them.

### An app's screens

An app's screen is code that comes from Cliquet. Mamilou refuses one that loads anything from elsewhere, serves it itself under a policy that lets it fetch nothing, and runs it in a sandboxed frame without an origin. It reaches neither Mamilou's pages nor its cookies, and can call only its own app.

A panel of Cliquet's, such as the one that takes a file, can call only the tool that it is for, on the draft that it was opened for. The tools that Cliquet keeps for its own screens stay out of reach. A panel in a conversation may send a message for the person, such as "the file is in". It makes the model answer, shows as the app's and not as the person's words, and the guard never counts it as something the person asked. Other screens send none.

### The secret shared with Cliquet

Mamilou holds `CLIQUET_EMBED_TOKEN`, which can do anything there: make and delete accounts, get a token for any of them, and say who is in each group. It goes only to `CLIQUET_URL`, never to the model, a page or the log. Cliquet publishes no port, and nobody signs in to it. Only the containers of `compose.yaml` reach it, and it still asks them for the secret.

**Where it stops.**

- Whoever has the database and `CONNECTOR_KEY` can open every token that is kept, and so act in Cliquet as the family and as each person. `CLIQUET_EMBED_TOKEN` alone is enough too, and so is taking over Mamilou.
- Anyone who may make apps can have the model change one of the `family` account's from any conversation. They can delete one, with its data, once they typed its name.
- Mamilou knows a new version by the word `publish` in the program that the model wrote. One that got there without the word, as a hostile page could lead the model to write, would be published without a card.
- A tap on a screen changes the app at once, without a card. A panel's message makes the model answer though the person typed nothing.
- A browser's WebRTC is outside any page's policy, an app's screen included.

## Calendar and scheduled tasks

The model reads the family calendar freely, and changes it only through a card that shows the event before and after. The change is written only if the event didn't change meanwhile. The key is a service account's: it sees only the calendars shared with it, and can invite nobody.

A scheduled task is set up only once a person approves its card. A run sees what its readers may see, and each tool keeps its mode. So what is on **Always** goes without a card, with nobody watching, such as a change to a note or in an app. What asks waits until a person answers.

**Where it stops.** A hostile page in the same conversation could lead the model to put the calendar's events in a search. A page that a scheduled run reads can steer it.

## What goes out, and to whom

[Where your data goes](your-data.md) says it in fewer words.

**Notifications.** Each one is encrypted for its device. The browser's push service sees when one goes, the server's address and `OWNER_EMAIL`, which each request gives as the contact, but not what it says. The device shows the conversation's title and the first line of the answer, on the lock screen too unless previews are hidden. Only the person who wrote is notified, or, for a scheduled task, its person or the family, and never while one of their pages shows the conversation.

**Model providers.** Each receives what its entries in [`MODELS`](models.md#the-models-line) read:

- **The model that answers**, which is `default` unless someone picked another: the whole conversation, and the messages that a search of past conversations finds.
- **`light`**: the first message of each conversation, for its title. The steps that a recap names, with their arguments and the start of their results. The start of each stored document, or a picture of its first page. The summaries of projects, the sentences that describe connectors, and the descriptions of tools.
- **`guard`**: what people wrote, and each call to judge with its arguments.

**Google Maps**, when its key is set, receives the places and the routes looked up. A map is Google's own frame in the page: it tells Google the reader's IP address and Mamilou's domain, with the reader's Google cookies. The results also reach the model that answers and `light`, and `guard` when a call holds them. Google's terms ask for [a model provider that neither keeps nor trains on them](connectors.md#maps).

**Wikimedia Commons** receives the words searched, the server's address and `OWNER_EMAIL`. It never sees a reader's address, and neither does Cliquet: Mamilou alone calls them.

**Exa, Google Calendar and the connectors** receive the calls that the model makes, once the administrator added their key.

**Voices** go through Mamilou, and only when they are set. The provider of `TRANSCRIPTION` receives each recording that a person makes, and sends back the text. The provider of `SPEECH` receives the text of each answer read aloud, in pieces. The browser calls neither. Mamilou keeps neither the sound nor the text once it answered, and logs neither. Without `SPEECH`, only voices that run on the device read aloud, so the text stays there.

**Cloudflare**, with that way in, is asked for Access's signing keys. Everything between a person and Mamilou goes through it too, so it could read that. **The machine's Docker** runs the commands, and never pulls an image for them.

Mamilou's only cookies remember the language and the theme.

**Where it stops.** What a provider keeps, and whether it trains on it, is up to its terms: [compare them](models.md#providers). Over `http` to a private host, a recording crosses that network without encryption. Whether a voice runs on the device is what the browser says of it.
