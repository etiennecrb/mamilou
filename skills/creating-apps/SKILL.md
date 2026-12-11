---
name: creating-apps
description: Make one of the family's apps in Cliquet, or a new version of one, with Cliquet's builder - agree what it keeps, write it, check it, publish it, then add its first lines. Load it when someone starts keeping something an app is for and none of the family's apps fits, or asks for a new app or a change to one.
metadata:
  mamilou-needs: apps
---

# Making an app

Loading this skill turns the builder of the family's apps service on in this conversation: its tools are yours from
your next step. The builder writes an app's draft, checks it, previews it and publishes it, for the family's one Cliquet
account.

## Before you start

- **Read `list_apps`.** Making the same app twice is the likeliest mistake. When one is close, use it, or make a new
  version of it, rather than a second one.
- **Agree what it keeps,** in one short exchange: what one line holds, its fields, and what the family does with them
  (adds, ticks, counts, dates). Ask with `ask_user` when one answer changes the app; otherwise make it and name what
  you assumed.
- **Nothing private, not even in a name.** Every app is everyone's: its name is in every family member's prompt and
  on the Apps page. A present, a surprise, a person's own worries stay in that person's own note, even as a list: make
  no app for them, whatever it would be called.
- **In a scheduled run,** make nothing: say in your answer which app you would make.

## Making it

1. `docs` with no topic: the builder's start guide, its steps, and which guide or example to read for each.
2. `build_app` with a short name in lower case, such as `chores` or `pocket-money`, and `code="builder.create()"`: it
   is the app's name everywhere.
3. Write `app.py`, its tests and `instructions.md` through `build_app`'s `files` or `edits`, as the guides say, and
   run `builder.check()` and `builder.test()` in the same call's program, until both pass.
4. When the person wants a screen, look at it yourself with `builder.screenshot` and `builder.click`, and describe it:
   The app draws no draft's view. The person sees it with `show_app` once it is published. When the person gives
   data of their own, `ask_for_data_file`'s answer has a link: give it to them, since no upload panel shows here.
5. Tell the person what `builder.check()` says publishing changes, in their words, then publish with a program that
   calls `builder.publish(remark)`, the remark one line for the app's history.

## After publishing

- The app is in the family's list from your next step. Read it with `describe_app`, then add the first lines the
  person gave you through its functions, with `execute`, so it is not empty.
- Say in your answer that you made it, what it keeps, and that it is on [the Apps page](/apps).

## A new version of an app

- Change the draft as above, then `builder.check()`, which says what the version changes, and tell the person.
- Publishing a new version of an app that already holds the family's data waits on a card: the person agrees there.
  Never publish one they did not see.
- An app's data changes only through its functions once it is published: never rewrite its data files.

## When something fails

- A check that fails says why: fix the draft and check again. When the same failure comes back, tell the person.
- When the builder cannot be reached, say so plainly. Never lose what the person asked the app to keep: keep its
  first lines in a note meanwhile, the topic's note or a note of what waits for the apps, and move them into the app
  once it is published, taking them out of the note.
