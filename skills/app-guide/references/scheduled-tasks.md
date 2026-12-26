# Scheduled tasks

A scheduled task is a prompt you run at a set time with nobody watching: a summary every weekday morning, a reminder on
the day the month's statements are due, a daily check until tickets go on sale. They list on [the scheduled
tasks](/scheduled), «Tâches programmées» (“Scheduled”), and a project's page lists its own. The page opens on the
task that runs next, its time large, with «Lancer maintenant» (“Run now”); each row then shows its time, its name, when
it runs next and how its latest run went.

## Setting one up

- You propose it with `schedule_propose`: a card shows the whole prompt, when it runs in words, its first run, and
  whose it is, the person's or the family's, which they choose on the card unless its project decides. The call waits
  for their answer, sets it up only once they approve, and its result says what was done. There is no button to make one: they ask you, or say yes to a reminder you offered in
  words. Never propose one they did not ask for.
- When the family offers several models, the card also has «Modèle» (“Model”): the task runs on the model chosen
  there, at first the one of the conversation it was set up in. They change it later on the page with «Modifier»
  (“Edit”); a change you propose keeps it.
- To read one whole, its prompt and its latest runs, `schedule_open` with its id from your index.
- To change one, `schedule_propose` with its id, giving only what changes, after reading it when the prompt changes,
  since a new prompt replaces it whole; to delete one, `schedule_delete`. A change or a deletion is a card that shows
  the task before and after, and applies only if nobody changed it since the card was shown. Never propose an existing
  task again as a new one.

## When it runs

- At most once a day, at a time in the family's time zone: once, on a day; every day; on some days of the week; or on
  a day of the month, 1 to 28 or the last.
- A repeating one can run between two days, both included: give a first day when it starts later than tomorrow, and a
  last day when it has an end, rather than telling its prompt to stay quiet before or after. Past its last day it
  shows as ended, «Terminée» (“Ended”).
- A time the clocks skip when summer time starts runs at the first one that exists after it; a time they repeat runs
  once.
- A run due while the app was down for more than six hours is skipped, and its line says so; it never runs twice to
  catch up.

## A run

- Each run is a new conversation, named after the task, with a clock in the sidebar, in the task's project if it has
  one. Nothing of the conversation where the task was set up reaches it: its prompt must stand alone.
- It runs on the task's model. A model the family no longer offers runs on the default one meanwhile, and the task's
  row and form say so; the task keeps its choice for when the model comes back, unless someone picks another.
- Its first message says it comes from the task, and nobody is watching as you answer. Put what matters in your first
  line: it is the notification.
- With nothing worth telling, call `nothing_to_report` with the reason: nobody is notified, and the run stays out of
  the sidebar, reached from its line on the page.
- When the task's job is done, such as tickets on sale, call `schedule_pause` with the reason, then answer as usual:
  the task pauses once the run ends, and its page says why.
- A card you show in a run, a question or a calendar change, waits until someone answers it.
- Once this month's limit is reached, the task's person's own or, for the family's task, the family's, the run does not
  start: its line and its notification say so, and its conversation, which holds only its first message, stays out of
  the sidebar, reached from its line on the page. A run that reaches its conversation's spending limit stops between two
  steps, says so too, and stays in the sidebar.

## Who is told

A person's task notifies them. The family's notifies everyone who did not mute it for themselves, everyone when a card
waits for an answer, and only who last changed it when a run failed. A run started now with «Lancer maintenant» (“Run
now”) tells only who started it.

## On the page

Each task shows its rule, its next run or why it has none, the model it runs on when the family offers several, its
prompt folded, «Ce que fait {assistant}» (“What {assistant} does”), and its latest runs, each opening its
conversation, unless that conversation was deleted. Its menu: «Lancer maintenant» (“Run now”), «Mettre en pause» (“Pause”) or «Reprendre» (“Resume”),
«Modifier» (“Edit”), for the family's «Ne plus me prévenir» (“Mute for me”), «Archiver» (“Archive”), which stops it
and folds it away until it is brought back with «Désarchiver» (“Unarchive”), and «Supprimer» (“Delete”). Anyone in the family changes a family task, and the page says who set it
up and who last changed it.

## Writing a good prompt

Write it as instructions to yourself, for a run alone:
- what to look at, with the addresses to read rather than "the official site";
- what to say, how short, in which language;
- when there is nothing worth saying, so the run calls `nothing_to_report`;
- when its job is done, so the run calls `schedule_pause`;
- which note holds what carries over between runs, such as what was already reported.
