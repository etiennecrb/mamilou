---
description: What Mamilou protects, where that stops, and what is left to you. The short version of its trust model.
icon: lucide/shield
---

# Security

The short version of the [trust model](trust-model.md), which has each protection in detail.

## What holds

- **Nobody opens Mamilou without signing in.** It has no passwords and publishes no port. Tailscale or Cloudflare Access says who each person is, and Mamilou refuses anyone else.
- **People are apart.** Someone else's private conversation answers as if it didn't exist, for the person and for the model.
- **Big steps wait.** A change to the calendar, a scheduled task, and a new version of an app that holds data need a person's approval. So does any tool [you set to **Ask**](connectors.md#what-each-tool-may-do).
- **Commands run in a box.** Each conversation has its own container, without network, keys, database, or the files of the others.
- **There is a way back.** Notes and apps keep their earlier versions.

## Where it stops

- **The data isn't encrypted on the disk**, except the keys typed in the app. Whoever has the machine, or root on it, can read everything, private conversations included.
- **Mamilou holds the Docker socket**, to make its containers. Someone who broke into Mamilou would control the host. Give it a machine of its own, or [rootless Docker](advanced.md#rootless-docker).
- **A model can be tricked.** A web page or a file can hide instructions. Mamilou treats them as text, and the big steps wait for you: read a card before you approve it. One can still be led to publish a new version of an app in a way that shows no card.
- **It is a young project.** No outside expert has checked its security.

## What is left to you

- Two-step verification on the accounts that open the door: yours at Tailscale or Cloudflare first, then everyone's.
- Updates, for the machine and for [Mamilou](update.md).
- An encrypted disk, and [backups](backup.md) that stay private.
- A spending limit [at your model provider](family.md#limits).
- No port of your router open to Mamilou. Neither way in needs one.

## Report a weakness

Not in a public issue: [this page](https://github.com/etiennecrb/mamilou/blob/main/SECURITY.md) says how to report it privately.
