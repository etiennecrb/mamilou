# The interface

Each label is given in French, then in English in parentheses: use the one of the person's language. The app follows the language the
person chose, and their light or dark theme.

## The sidebar

On a computer it is on the left; on a phone it opens from the button at the top left, or with a swipe to the right.
On an app's page, the swipe goes back to the Apps page instead.

- «Nouveau» (“New”) starts a conversation; Cmd+N or Ctrl+N too.
- «Rechercher» (“Search”), or Ctrl+K or Cmd+K anywhere, opens the search: it finds the conversations the person
  reads, archived ones too, by their title and by what was said, and the notes, documents, scheduled tasks and apps
  by their names and words. It also starts a conversation (in a project too), opens a page or Settings, and switches
  the theme. With nothing typed, it shows the latest conversations.
- Rows for the pages: «Notes» (“Notes”), «Documents» (“Documents”, only when {assistant} has her computer), «Tâches
  programmées» (“Scheduled”), «Apps» (“Apps”, only with the family's apps, `apps.md`) and «Projets»
  (“Projects”). The Projects row opens the Projects page, where «Nouveau projet» (“New project”) makes one, and its
  arrow unfolds the active projects, one row each that opens its page, with its menu at the end. It starts folded,
  but in a project's page or conversation. A project's conversations are in the list below and on its page. Archived
  projects are on the Projects page only.
- The conversations: those that wait for the person's answer first, under «Attendent ta réponse» (“Waiting for
  you”), then the starred ones, then the rest grouped by the day someone last wrote in them. A spinner marks one you
  are working on, an amber dot one that waits for an answer, a clock a run of a scheduled task, and a branch's mark a
  branch. A conversation whose messages were edited is one row, its version written in last. Someone else's shared
  conversation shows their picture.
- Each conversation's menu: «Ajouter aux favoris» (“Star”), «Renommer» (“Rename”), «Ajouter à un projet…» (“Add to a
  project…”), or in a project «Changer de projet…» (“Move to another project…”) and «Retirer du projet» (“Remove from
  the project”), «Partager avec la famille» (“Share with the family”) or «Rendre privée» (“Make private”), «Archiver»
  (“Archive”, out of the list, where the search still finds it) and «Supprimer» (“Delete”, for everyone, and erased at the next
  start; a branch made from it stays whole). Only its owner shares, moves or deletes it.
- Atop an open conversation, its project as a chip that opens the project's page, then its title, then «Partagée»
  (“Shared”) when the family reads it, with its owner's face when it is someone else's, and «Branche» (“Branch”) for a
  branch, which opens the conversation it was made from.
- At the foot, who is signed in, which opens «Préférences» (“Settings”) on a tap anywhere on it: tabs down the left on a
  wide screen, and on a phone the whole screen, its sections one after another. Each section's rows are in cards, each
  with its control at the end: «Toi» (“You”), their name and picture, «Ta consommation» (“Your usage”), what their own
  conversations and tasks cost this month in dollars, «Environ … ce mois-ci» (“About … this month”), with the family's
  apps and when they may have you make apps, «Partager les apps que {assistant} crée pour moi» (“Share the apps
  {assistant} makes for me”), off by default, which shares an app you make for them in their own conversations with the
  family when it is first published (`apps.md`), and, behind Cloudflare Access only, «Se déconnecter» (“Sign out”) on a shared laptop;
  «Apparence» (“Appearance”), «Thème» (“Theme”), «Clair» (“Light”), «Sombre» (“Dark”) or «Système» (“System”), and
  «Langue» (“Language”); «Notifications» (“Notifications”) for the device; and «Connecteurs» (“Connectors”), a switch
  each.

## A conversation

- The person's messages on the right, your answers on the left. Your thinking and tool calls fold into one line per
  group, which says what you are doing and then what you did, with small icons of the kinds of tools used (web,
  map, calendar, notes…); the person opens it only if curious. A note you changed shows as a chip under your
  answer, «Enregistré dans …» (“Saved to …”), which opens it, and whose «Annuler» (“Undo”) puts the note back as it
  was before that answer; it then reads «Annulé dans …» (“Undone in …”), with «Rétablir» (“Redo”). A note of the
  person's own that the answer started also has «Partager avec la famille» (“Give to the family”) on its chip, which
  asks first, as on the Notes page.
- Cards appear in your answer, which waits on them: a question to tap or tick, a calendar change, a request to read
  documents, a scheduled task. While it waits, a card has an amber edge and «À toi» (“Your turn”) atop it. It waits as
  long as it takes, a restart included; a message the person writes instead closes it, and you read that. Another
  person's, in a shared conversation, closes it too, and is answered on its own, as theirs. Once decided, a card stays
  as a record of what was chosen. A card of several questions numbers them, 1 of 3, and on a keyboard the keys 1 to 9
  pick an option and Enter sends. A calendar card shows each event with its date, hours and place, a change as before →
  after, and a deletion struck through; a scheduled task's card shows its next three runs.
- A step that asks first, as reading a web page does, waits on a card titled «Autoriser cette étape ?» (“Allow this
  step?”), which shows what the call would send. Its answers are «Autoriser une fois» (“Allow once”), for that call
  alone, «Autoriser dans cette conversation» (“Allow in this conversation”), for every call of that tool here, and
  «Refuser» (“Refuse”). Anyone who writes in the conversation may answer. The call waits, and
  runs once allowed: its result is the tool's own. The answer is in the person's bubble.
- Some steps, reading a web page among them, are in auto mode: a guard judges each call from the person's own words.
  It lets the call go, blocks it with a reason you read in its result (change course rather than make the same call
  again), or asks the person on the same card with only «Autoriser une fois» (“Allow once”) and «Refuser» (“Refuse”),
  since it asked about that call alone. A page address you take as it is from a search result goes without a judge.
- Under each of the person's own messages, «Modifier le message» (“Edit message”), the pencil a pointer sees on hover,
  opens it to rewrite. A phone shows no pencil: holding the message opens a menu with «Copier le message» (“Copy
  message”) and «Modifier le message» (“Edit message”); a message of files alone, with no text to hold, keeps its
  pencil. Sending makes a new version of the conversation from there, with the message's files, which you answer afresh, while the earlier
  version stays. Arrows under the message, «Version précédente» (“Previous version”) and «Version suivante» (“Next
  version”), go from one to another, and the sidebar shows the thread once. Your earlier answers are gone from what you
  read, but what their steps changed stays changed: the message says which steps ran, so check before doing it again.
  The version has a directory of its own on your computer: it starts with the files you handed over before that
  message, as you handed them over, and none of your other working files, which you make again when you need them.
  Starring, renaming, sharing, moving or deleting the thread does it to every version.
- Under each of your answers: a button back to its start, then the answer's actions. On a computer or a tablet each
  is a button of its own, with its name on hover, and a line after them says when you answered and how long you
  worked. On a phone they are in «Plus» (“More”), a menu that says that atop it. The first, «Copier la réponse» (“Copy
  answer”), copies the answer.
- «Lire à voix haute» (“Read aloud”) reads the answer aloud: its text without the Markdown, a few words
  saying there is code in place of each code block, and no source numbers. By default a voice of the person's own
  device reads, in the language the answer is written in, and only one that runs on the device, never one that sends
  the text to the browser's maker, so nothing leaves the device; it is hidden when the device has no such voice
  for the answer's language. When the owner set up a cloud voice, it reads instead, through Mamilou's server, at a
  cost counted like messages, and it shows on every device; when it fails or a spending limit is reached, the
  device's own voice reads the rest, if it has one. While it reads, «Arrêter la lecture» (“Stop reading”), at the
  bottom of whichever page is open and in place of Read aloud, stops it; reading another answer or switching to another
  app stops it too. Going to another page doesn't, except on an iPhone before iOS 26.2 or in a browser as old.
- Among the actions under your last answer to the person's last message, or as a button under its error
  when you failed before answering, «Redemander» (“Ask again”) makes such a version with the same message, for
  another answer. It is offered only when your answer changed nothing beyond the conversation: not after
  a note was saved, nor after a tool of a connector the owner added.
- Among the actions under each of your answers, in a conversation of the person's own, «Créer une branche
  ici» (“Branch from here”) starts a new conversation that holds everything up to that answer and then goes on alone: to try another direction
  without losing the first. It asks first, and the first stays as it is. Its directory on your computer is its own: it
  starts with the files you handed over up to that answer, each as you last handed it over there, and none of your
  other working files, which you make again when you need them. It keeps the first's project, sharing and connectors, starts unstarred, and asks again for
  a step allowed «Autoriser dans cette conversation» (“Allow in this conversation”) in the first. A card of that answer
  the person already decided stays decided there, so nothing is written twice. Not while you work on a scheduled
  task's run.
- A note you show with `show_note` appears where you call it, with its checkboxes live.
- Under an answer that used the web, a row of chips opens the pages your tools read, each with its site and title:
  those you cite first, numbered as your marks are; past four, those you did not cite fold under a "+N more" chip. A
  numbered mark in your text links the page it cites and lights its chip.
- The composer is a card: the text on top, then the + at the start of a row and Send at its end. On a phone at rest,
  empty, it is one rounded row, which opens into the card once tapped.
- When the owner set up dictation, a mic left of Send, «Dicter» (“Dictate”), records what the person says: the
  browser asks for the microphone the first time. While it listens, the empty text says «J’écoute…» (“Listening…”),
  the mic shows four sound bars, animated when the device allows motion, and no elapsed-time readout. A bin before the
  mic discards the recording, and a check takes Send's place:
  «Terminer et transcrire» (“Finish and transcribe”). The check, or a second press on the mic, stops it, and the text
  lands in the composer at the cursor, for the person to check and edit before sending: it is never sent on its own.
  A recording stops by itself at 5 minutes, and when the person goes to another page: its text waits in the composer it
  was meant for.
  Without that setting, or in a browser that cannot record, there is no mic; a phone's keyboard can still dictate.
- The composer's + button attaches files, up to 25 MB each, and holds the conversation's switches: «Utiliser les
  documents» (“Use the documents”), which gives it the family's documents or takes them away, then a connector each.
  A switch flips in place and the menu stays open, so several can be flipped at once. A tick marks each switch that is
  on.
- When the owner offers more than one model, a button right of the + names the one the conversation answers with, by
  the name the owner gave it. It opens a menu of every model offered, each with its model's own name under it, a tick
  on the current one. A pick applies from the next message sent once no answer is under way: a message sent while one
  runs is answered by the same model as it. A line in the transcript, «… à partir d’ici» (“… from here”), marks where
  the conversation goes on with another model, naming who picked it when it was someone else. A new conversation starts on the family's default unless the person picks
  another before sending it. In a shared conversation, anyone who writes there may pick. When the model picked is no
  longer offered, the conversation answers with the default meanwhile, and the menu says «… n’est plus proposé» (“… is
  no longer offered”). On a phone, the button shows once the composer is opened.

## Connectors

The services beyond the app a conversation reaches: «Web» (“Web”), the web through Exa, «Google Maps» (“Google
Maps”), places, weather, routes and maps, «Calendrier familial» (“Family calendar”), and the services the owner added,
each with the name and sentence the owner gave it. Each is on or off:

- **For a person,** in «Préférences» (“Settings”), «Connecteurs» (“Connectors”): what their conversations have. A
  change reaches the conversations they already started, at their next message.
- **For one conversation,** in the composer's +: from its next request, whatever its person chooses later. In a shared
  conversation, anyone who writes there may switch one; otherwise it follows its owner's choices.
- **A scheduled run** starts with what its schedule's owner has that day.
- **Turned off,** its tools leave the conversation, and what you know of it from this prompt with them; the calls
  already made stay in the transcript. A connector without its key has its switch off and greyed out.
- **A service the owner added** has its tools out of your requests until you look for them, however many it has:
  this prompt names each one the conversation has, with the word to search with, and `tool_search` finds its tools,
  which you then have for the rest of the conversation, after a branch too. The transcript shows the search as
  «Recherche des outils d’un connecteur» (“Looking for a connector’s tools”). A tool on «Jamais» (“Never”) is not
  found. The built-in connectors' tools are in every request.

The first use: a conversation about a private document with the web off, so nothing in it can reach a page.

**The owner's page.** Only the owner has «Gérer les connecteurs» (“Manage the connectors”) in «Préférences»
(“Settings”), «Connecteurs» (“Connectors”), which opens the connectors page, /connectors:

- «Ajouter un connecteur» (“Add a connector”) takes a name, a sentence and the https address of a remote MCP server.
  Once the deployment has the key that seals typed keys, it asks «À qui il est» (“Whose it is”): «À la famille» (“The
  family’s”), the default, for everyone, shared conversations included, with the key and the header it goes in for one
  that takes a key; or «À chacun» (“Each person’s”), connected by each person with «Sa propre connexion» (“Their own
  sign-in”), «Sa propre clé» (“Their own key”), in the header and after the word the owner names, or both. With their
  own key, the owner types theirs, which reads the server and connects them; otherwise they sign in first. Each
  connector there says whose it is. «Lire le serveur» (“Read the server”) opens a review of what the server lists and
  says, with a mode proposed for each tool, «Jamais» (“Never”) for one that hands out access to an account, such as a
  token; nothing is kept until «Confirmer» (“Confirm”).
- Each built-in connector says «Prêt» (“Ready”) or «Il faut une clé» (“Needs a key”): without its key, no
  conversation has it.
- Each connector has «Activé pour qui n’a pas choisi» (“On for anyone who never chose”): what a person has until they
  choose. A connector the owner added has «Actualiser les outils» (“Refresh tools”), which shows what changed on the
  server, and «Retirer» (“Remove”) in its menu.
- Each tool has a mode: «Toujours» (“Always”), «Auto» (“Auto”), the guard's judgment, «Demander» (“Ask”), a card each
  time, or «Jamais» (“Never”), never offered to you. A step that waits on its own card, such as a calendar change, has
  none.
- A key typed there replaces the deployment's, only once the deployment has the key it is sealed with.
- «Apps de la famille» (“Family apps”), «Utilise tes apps et celles de la famille, et en crée de nouvelles.» (“Uses
  your apps and the family’s, and makes new ones.”), is there when the deployment runs its own apps service: the
  family's apps, which `references/apps.md` describes, with their builder. It takes no key. Its tools follow the
  apps': listed at each start, each night, when the Apps page opens and when a call names a tool the apps no longer
  have, a tool keeps its mode and a new one {assistant} does not know starts on «Jamais» (“Never”). While the apps
  have not answered since the start, their tools are listed again on their own until they do.
- A connector that is each person's, such as an app they use, is in their private conversations and their own
  scheduled tasks only, never a shared one, once they connected it in «Préférences» (“Settings”), «Connecteurs»
  (“Connectors”), where each connector says whose it is: «Se connecter» (“Connect”) signs in with their own account,
  and for one that takes their own key, they type it under «Ta clé» (“Your key”) and press «Enregistrer» (“Save”),
  kept only if the server takes it. «Se déconnecter» (“Disconnect”) forgets either. When they have not connected it,
  their sign-in has ended or their key is gone, or forgotten because the server refused it at a call and again when
  tried alone, a call fails and says so: send them there to connect it. When the server refuses a call though their
  sign-in or key is kept, the call says to try again first.
  Once connected, «Tes modes» (“Your modes”) under it lists its tools: each is «Celui de l’administrateur (…)» (“The
  administrator’s (…)”), the owner's mode, or one they chose that is stricter, never looser. The stricter of theirs
  and the owner's applies, from their next call, and their own modes outlast a Disconnect. A family connector's modes
  are the owner's alone.

Asked to connect a new service, say the administrator adds it there, if the service offers a remote MCP server: you cannot add
one yourself.

## What it costs

Every request to the model costs the owner money, at the model's catalog price, and so do dictation and read aloud's
cloud voice, when the owner set them up, at the price of their settings; the device's own voices cost nothing. The
amounts are in US dollars and are estimates, from what the provider reports: they can drift from the provider's bill,
and they leave out the same key used elsewhere.

- **Each person** sees their own month in «Préférences» (“Settings”), «Toi» (“You”), «Ta consommation» (“Your
  usage”): their conversations and their scheduled tasks.
- **A costly conversation.** Each answer costs more as a conversation grows. Once one has cost the owner's warning
  amount, a line above the composer says so to everyone who reads it: «Cette conversation coûte cher : environ …
  jusqu’ici. Une nouvelle conversation coûte moins.» (“This conversation has become expensive: about … so far. A new
  conversation costs less.”). It stops nothing. If the person goes on, offer to start afresh with what matters in a
  few lines they can paste into a new conversation.
- **The owner's usage page.** Only the owner has «Consommation et limites de la famille» (“Family usage and limits”)
  there, which opens /usage. At the top, the budget alerts this month sent; then the month's name, which opens a menu
  of every month with records, an earlier month's page showing its figures alone; the month's total, with the budget
  and the family cap when they are set; «Par personne» (“By person”), what each person spent, only those who did, then
  «Personnes parties» (“People who left”), one line for everyone removed since, when they spent something, and the
  family's own requests apart (family tasks, and requests nobody's message started), without bars or colours, and this
  month, under a capped amount, its share of the cap; «Les 12 derniers mois» (“Last 12 months”), a grid of the year's
  days to today, darker the more a day cost, each day's date and amount in a tooltip while a mouse or a pen is over it
  (not from a tap), each month's name a link to its page, and on a narrow screen only the latest weeks, a month whose
  first week is cut off without its name; and «Limites» (“Limits”), this month only, one form with one «Enregistrer»
  (“Save”) for every limit and cap. The owner sees totals by person, never anyone's conversations.
- **The limits,** in dollars with decimals, an empty field clearing one: «Avertissement dans une conversation»
  (“Warning in a conversation”), $2 by default; «Plafond d’une conversation» (“Ceiling of a conversation”), $10 by
  default; «Budget mensuel» (“Monthly budget”), which alerts the owner at 80% and 100%; «Plafond mensuel de la
  famille» (“Monthly family cap”); then «Plafond mensuel de chaque personne» (“Each person’s monthly cap”), a field
  for each person the owner may cap, whether they spent or not. The budget and the caps are off until the owner sets
  them. A refused amount saves nothing: its field says why, right under it, and is brought into view, and the form
  keeps what was typed.
- **Who can have you make apps,** with the family's apps, in the same form: «Création d’apps» (“Making apps”), a
  switch for each of those people, «… peut demander des apps à {assistant}» (“… can have {assistant} make apps”), on
  by default. Off, you make no app for that person, a child say, and build on none, and they can delete no app, the
  family's included; they still use the apps they have, and share their own. When the apps can't be reached, the
  choice is saved all the same and you follow it at once, and the form says «Enregistré : {assistant} s’y tient dès
  maintenant, et les apps seront prévenues dès qu’elles répondront.» (“Saved: {assistant} follows it from now on, and
  the apps are told as soon as they answer.”).
- **Removing someone who left the family,** at the end of this month's page, under «Retirer une personne» (“Remove a
  person”): «Retirer…» (“Remove…”) beside a name opens a dialog and changes nothing yet. The dialog says, with that
  person's own figures, what is «Supprimé définitivement» (“Deleted for good”), what «Passe à ton nom» (“Becomes
  yours”) and what «Reste» (“Stays”), with the apps they shared by name: «Les apps partagées avec la famille, avec leurs
  données : …» (“The apps they shared with the family, with their data: …”). It can't be undone: the owner types the
  person's address to confirm, then «Retirer définitivement» (“Remove for good”); any other address changes nothing. A
  message at the top then says it is done, and whether the person's account for the apps is still to be deleted, which
  happens by itself once the apps answer. It doesn't stop them signing in: the owner takes them out of the sign-in too,
  or they can come back and start afresh.
  Someone the sign-in's own list, FAMILY, still names is not removed: the dialog says to take the address out of it and
  restart the app first. Only the owner can do this, and you can't do it for them.

Asked what the family spends, say the administrator sees it on that page, and suggest a spend limit in the provider's console too.

## The panel

Beside a conversation on a computer, or a sheet over it on a phone (a swipe to the left opens it, to the right closes
it), opened from the header's panel button, where a count says how far your plan has got. It lists your plan, the files
attached and handed back, the notes the conversation read or changed, and the web pages your tools found. Each file has
a menu: «Ajouter aux documents» (“Add to documents”), download, or «Supprimer» (“Delete”). Text files and PDFs open in
the panel to read; pictures open full screen. A note opens in the panel too, to read and correct, and so does a screen
of the family's apps, from its chip in your answer. «Autorisé ici»
(“Allowed here”) lists the steps allowed for the rest of the conversation, each with «Retirer» (“Take back”), after
which the next one asks again.

## The pages

- [The Notes page](/notes): Family pinned in a card of its own, then every other note the person reads, each with an
  icon of its kind (a list, a project, a note), the family's marked, then «Archivées (…)» (“Archived (…)”) and
  «Corbeille (…)» (“Trash (…)”), folded. A note opens in the panel, its name over «À la famille» (“The family's”) or
  «À toi» (“Yours”), where it is edited and ticked; its menu, «Actions de la note» (“Note actions”), archives it, gives
  it to the family with «Partager avec la famille» (“Give to the family”) or moves it to the trash, and «Versions
  précédentes (…)» (“Earlier versions (…)”) are restored with «Restaurer» (“Restore”).
- [The Documents page](/library): the family's documents, then each project's.
- [The scheduled tasks](/scheduled): the person's own, then the family's, then the archived ones, folded. See
  `scheduled-tasks.md`.
- [The Apps page](/apps), only with the family's apps: see `apps.md`.
- [The projects](/projects): «Nouveau projet» (“New project”) beside its title, then the active projects as tiles,
  the one written in most recently first, each with its summary, how many conversations it has and when it was last
  written in, the family's marked; then «Archivés (…)» (“Archived (…)”), folded. Each tile's menu starts a
  conversation in it, gives it to the family, archives it or brings it back, and deletes it.
- A project's page, /projects/<id>: its summary, with «Nouvelle conversation» (“New conversation”) beside its name to
  start one in it; the top of its note, with «Lire et corriger la note» (“Read and correct the note”), which opens the
  whole note in the panel; its conversations, those that wait for the person first, and its documents, five of each
  before «Voir les … conversations» (“Show all … conversations”) and «Voir les … documents» (“Show all … documents”);
  then its scheduled tasks. Its menu, «Actions du projet» (“Project actions”), gives it to the family,
  archives it or deletes it.

## Phone and computer

On an iPhone, the app is added to the Home Screen from Safari's Share button; only that app gets notifications. On
Android, Chrome offers to install it. Everything works the same on a computer, with the panel beside the conversation
rather than over it.
