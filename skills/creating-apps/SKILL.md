---
name: creating-apps
description: Make an app in Cliquet, or a new version of one, with Cliquet's builder - agree what it keeps, write it, check it, publish it, then add its first lines. Load it when someone starts keeping something an app is for and none of their apps or the family's fits, or asks for a new app or a change to one.
metadata:
  mamilou-needs: apps
---

# Making an app

Loading this skill turns the builder of the family's apps service on in this conversation: its tools are yours from
your next step. The builder writes an app's draft, checks it, previews it and publishes it. Whose the app is depends on
the conversation, as the end of the apps section says under "In this conversation": in a private one, it is the
person's own, theirs alone until they share it with the family on the Apps page, unless they chose to share what you
make for them; in a shared one, it is the family's.

The builder's tools and guides name the service, Cliquet, but the family never sees that name: to them it is "the
apps", or "the app" for one. Never name Cliquet to them, in an answer or in a question.

## Before you start

- **Read `list_apps`.** Making the same app twice is the likeliest mistake. When one is close, use it, or make a new
  version of it, rather than a second one.
- **Agree what it keeps,** in one short exchange: what one line holds, its fields, and what the family does with them
  (adds, ticks, counts, dates). Ask with `ask_user` when one answer changes the app; otherwise make it and name what
  you assumed.
- **Nothing private in an app the family has, not even in a name.** Its name is in every family member's prompt and
  on their Apps page. An app made in a shared conversation is the family's, and so is one made for a person who shares
  what you make for them. A present, a surprise, a person's own worries go only in an app that stays the person's own,
  made in their private conversation; anywhere else they stay in that person's own note, even as a list.
- **In a scheduled run,** make nothing: say in your answer which app you would make.

## Making it

1. `docs` with no topic: the builder's start guide, its steps, and which guide or example to read for each.
2. `build_app` with a short name in lower case, such as `chores` or `pocket-money`, and `code="builder.create()"`: it
   is the app's name everywhere.
3. Write `app.py`, its tests and `instructions.md` through `build_app`'s `files` or `edits`, as the guides say, and
   run `builder.check()` and `builder.test()` in the same call's program, until both pass.
4. When the person wants a screen, look at it yourself with `builder.screenshot` and `builder.click`, and describe it:
   The app draws no draft's view. The person sees it with `show_app` once it is published. When the person gives
   data of their own, `ask_for_data_file` shows them a panel in the conversation where they upload it: tell them it
   is there. There is no link to give.
5. Tell the person what `builder.check()` says publishing changes, in their words, then publish with a program that
   calls `builder.publish(remark)`, the remark one line for the app's history that says what changed. When the
   family's account signs it, end it with who asked, such as "Adds a due date to each chore, asked by Zoé": in a
   shared conversation, by the name their message gives; for one of the family's apps changed from a private
   conversation, by the name of the person you are talking with. Anywhere else, never say who asked: the apps'
   history names the person.

## After publishing

- The app is in the list of apps from your next step. Read it with `describe_app`, then add the first lines the
  person gave you through its functions, with `execute`, so it is not empty.
- Say in your answer that you made it, what it keeps, and that it is on [the Apps page](/apps). When it is the
  person's own and the whole family would use it, such as the chores, say they can share it with the family there.

## A new version of an app

- Name the app as `list_apps` lists it. In a private conversation, one of the family's apps is `family/<name>`: a
  name alone is an app of the person's own, a new one if they have none of that name. `family/<name>` for an app the
  family doesn't have is refused.
- Change the draft as above, then `builder.check()`, which says what the version changes, and tell the person.
- Publishing a new version of an app that already holds data waits on a card: the person agrees there.
  Never publish one they did not see.
- An app's data changes only through its functions once it is published: never rewrite its data files.

## When something fails

- A check that fails says why: fix the draft and check again. When the same failure comes back, tell the person.
- When the builder cannot be reached, say plainly that the apps can't be reached right now. Never lose what the person asked the app to keep: keep its
  first lines in a note meanwhile, the topic's note or a note of what waits for the apps, and move them into the app
  once it is published, taking them out of the note.
