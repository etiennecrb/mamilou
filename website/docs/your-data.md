---
description: What stays at home, what goes out, to whom, and when. A plain list of everything Mamilou sends outside.
icon: lucide/map-pinned
---

# Where your data goes

Your family's data is kept at home, on Mamilou's computer. To answer you, Mamilou sends some of it to the AI provider your family chose. This page lists everything that goes out.

## What stays at home

Conversations, notes, documents, scheduled tasks, apps and their data, pictures and names are all in one place: Mamilou's computer. The authors of Mamilou receive nothing. It has no ads, and counts no visits.

## What goes out each time

**Your AI provider** receives, for each answer:

- the whole conversation, with the files you attached to it;
- the Family note, and what your other notes, your documents and your apps are about, in a line each;
- what Mamilou reads to answer: a note, a document, a past message, an app, the calendar, or another service.

When you add a document, your provider also receives the start of it, or a picture of its first page, to write the line that says what it is.

It gets your names, and sometimes the first part of your email addresses, but not the whole. And the Family note may hold ages, allergies and habits. So [who your provider is, and what it keeps](models.md#providers), is the choice that matters most.

If your family uses several providers, each receives [what its own model reads](models.md#the-models-line).

## What goes out only if you connect it

Nothing goes to any of these until the person who runs Mamilou adds it.

[Exa](connectors.md#the-web)
:   The words searched and the pages opened, when Mamilou searches the web.

[Google Maps](connectors.md#maps)
:   The places and routes looked up. When a map shows on your screen, your IP address and Google's own cookies.

[Google Calendar](connectors.md#the-calendar)
:   The days and words looked up. The events you add or change, once you approve them.

[Your voice provider](connectors.md#a-voice)
:   Your recording, when you dictate. The text of an answer, when a cloud voice reads it to you.

[Any other service](connectors.md#any-mcp-server)
:   What Mamilou sends it, each time it uses it.

## What goes out besides

[Your way in](install.md#2-prepare-the-way-in)
:   If you use the Tailscale app, it knows which of your devices talk, and when, but [can't read what they say](https://tailscale.com/docs/concepts/can-tailscale-decrypt-traffic). If you sign in with a code received by email, that is Cloudflare Access. It knows who signs in, and when, and [could read](https://developers.cloudflare.com/data-localization/regional-services/http-requests/) what passes between you and Mamilou.

Wikimedia
:   The words searched, when Mamilou looks for a picture. The email address of the person who runs Mamilou goes with them, because Wikimedia's rules ask for a contact.

Apple, Google, Microsoft or Mozilla
:   That a notification was sent, and when, if you turned notifications on. The email address of the person who runs Mamilou goes with it, as a contact. What it says is encrypted.

## How to send less

- **Keep the Family note short.** It goes with every conversation.
- **Leave out what isn't needed.** For a letter, you can hide the numbers before you take the photo.
- **Turn off the web, Maps and the other services** in a conversation about a private paper, with the **+** menu. A web page could trick Mamilou into searching for what is in it.
- **Never write passwords or card numbers** in Mamilou.

## Delete your things

You delete a conversation, a document or an app from its menu. It disappears at once, and is gone from the disk after Mamilou's next start. Two things stay: a branch you made from a conversation, with what was said before it, and what Mamilou wrote in your notes. A note goes to the trash first, which empties after 30 days. [Backups](backup.md) keep all of it a little longer, until they are deleted too: 30 days with our script. What a provider already received follows its own rules.

For the complete and technical version, read the [trust model](trust-model.md).
