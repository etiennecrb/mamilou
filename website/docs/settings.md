---
description: Every line of the .env file, what it does, and which ones you need. And how to switch from one way in to the other.
icon: lucide/sliders-horizontal
---

# Settings

Every line of `.env`. After a change, run `docker compose up -d` in `~/mamilou`.

## Always

| Setting | What it does |
| --- | --- |
| `COMPOSE_PROFILES` | What runs: `tailscale` or `cloudflare`, then `apps` for [the family's apps](advanced.md#the-apps-service) |
| `OWNER_EMAIL` | Your address, as you sign in. It makes you the administrator. [What a change does](family.md#change-the-administrator) |
| `TZ` | The time zone of dates and scheduled tasks. `Europe/Paris` if it is empty |
| `MODELS` | [Which models answer](models.md#the-models-line). Empty, a scripted one does |
| `CONNECTOR_KEY` | Seals the keys typed in the app. **Never change it**, or they are lost |

## Model providers

Only the ones that `MODELS` names need a key.

| Setting | Provider |
| --- | --- |
| `ANTHROPIC_API_KEY` | Anthropic |
| `OPENAI_API_KEY` | OpenAI |
| `MISTRAL_API_KEY` | Mistral |
| `FIREWORKS_API_KEY` | Fireworks |
| `GEMINI_API_KEY` | Google Gemini |
| `OPENROUTER_API_KEY` | OpenRouter |

## The way in

| Setting | What it does |
| --- | --- |
| `TS_AUTHKEY` | Tailscale: the auth key that joins the tailnet, the first time only |
| `TS_HOSTNAME` | Tailscale: the first part of Mamilou's address, `mamilou` if it is empty |
| `FAMILY` | Tailscale: [the others let in](family.md#add-someone), with commas between their addresses |
| `CLOUDFLARE_TUNNEL_TOKEN` | Cloudflare Access: the tunnel's token |
| `ACCESS_TEAM` | Cloudflare Access: the team's name, and only its first part |
| `ACCESS_AUD` | Cloudflare Access: the application's tag |

## The apps

| Setting | What it does |
| --- | --- |
| `CLIQUET_URL` | Where Cliquet answers. Leave it, or empty it [to run without apps](advanced.md#without-apps) |
| `CLIQUET_EMBED_TOKEN` | The secret that Mamilou and Cliquet share, 32 characters or more |
| `CLIQUET_SECRET_KEY` | Cliquet's own secret |

## Optional

| Setting | What it does |
| --- | --- |
| `ASSISTANT_NAME` | Another name for your assistant, instead of Mamilou. 40 characters at most |
| `APP_URL` | Mamilou's own address, for [services that people sign in to](connectors.md#any-mcp-server) |
| `TRANSCRIPTION` | [Dictation](connectors.md#a-voice) |
| `SPEECH` | [A better voice](connectors.md#a-voice) to read answers |
| `EXA_API_KEY` | [The web](connectors.md#the-web). Better typed in the app, where it is sealed |
| `GOOGLE_MAPS_API_KEY` | [Maps](connectors.md#maps). Better typed in the app |
| `GOOGLE_CALENDAR_KEY` | [The calendar](connectors.md#the-calendar). Better typed in the app |
| `GOOGLE_CALENDAR_ID` | Which calendar, with the key above |
| `GOOGLE_MAPS_EMBED_KEY` | [Maps drawn in the answers](connectors.md#maps). Browsers see it |
| `HOST_DOCKER_SOCKET` | Where Docker listens, for [rootless Docker](advanced.md#rootless-docker) |

`compose.yaml` sets the others itself: they are in [Other setups](advanced.md#without-composeyaml). When a setting is wrong, Mamilou doesn't start, and [its log names it](troubleshooting.md#a-container-restarts).

## Switch the way in

You can go from Tailscale to Cloudflare Access, or back. The data stays.

1. [Prepare the new one](install.md#2-prepare-the-way-in).
2. Stop everything, before you change `.env`:

    ```bash
    docker compose --profile '*' down
    ```

3. Change `COMPOSE_PROFILES`, fill in the new way's lines, and run `docker compose up -d`.
4. Send everyone [the new message](family.md#add-someone). The address is a new one, so they put it on their home screen and turn on notifications again.

Everyone must sign in with the same email address as before, or Mamilou takes them for someone new. Your own things follow `OWNER_EMAIL`. If you use `APP_URL` or a Maps Embed key, give them the new address too.
