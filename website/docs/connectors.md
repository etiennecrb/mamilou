---
description: Connect the web, maps, the family calendar, a voice, or any remote MCP server, and choose what each tool may do alone.
icon: lucide/plug
---

# Connectors

What Mamilou can reach outside itself. Each one is optional, and off until it has its key.

| To reach | Service | Its key goes in | Cost, on 22 December 2026 |
| --- | --- | --- | --- |
| [The web](#the-web) | Exa | The app | [$10 of use a month](https://exa.ai/pricing) is free |
| [Maps](#maps) | Google Maps | The app and `.env` | [10,000 requests a month](https://developers.google.com/maps/billing-and-pricing/pricing) are free, with a card on file |
| [The calendar](#the-calendar) | Google Calendar | The app | [Free](https://developers.google.com/workspace/calendar/api/guides/quotas) |
| [A voice](#a-voice) | Mistral or OpenAI | `.env` | About 24 cents for an hour of dictation |
| [Anything else](#any-mcp-server) | A remote MCP server | The app | The service's own |

In the app, open **Settings > Connectors > Manage the connectors**, which only you have. A key typed there is sealed with `CONNECTOR_KEY`. The same key in `.env` is in clear text.

What each service receives is in [Where your data goes](your-data.md).

## The web

Search, reading pages, and longer research. Make a key on Exa's [API keys page](https://dashboard.exa.ai/api-keys), and paste it under **Web**.

A search costs less than one cent. Research costs from 1 cent to $1, so you may want to set **Researching the web** to [**Ask**](#what-each-tool-may-do).

## Maps

Places, routes and the weather. In a [Google Cloud](https://console.cloud.google.com) project with billing:

1. Enable **Maps Experience agent tools**, once called [Maps Grounding Lite](https://developers.google.com/maps/ai/grounding-lite).
2. Create an API key restricted to that service, and paste it under **Google Maps**.

To draw maps in the answers, make a second key, as browsers can see this one:

1. Enable the [Maps Embed API](https://developers.google.com/maps/documentation/embed/quickstart), which is free.
2. Create a key restricted to that API and to your address, `https://mamilou.example.com/*`.
3. Write it in `.env`, then run `docker compose up -d`:

    ```ini title=".env"
    GOOGLE_MAPS_EMBED_KEY=your-second-key
    ```

Nothing stops Mamilou after the free requests: [lower the daily quota](https://developers.google.com/maps/billing-and-pricing/manage-costs) to 300 to stay under 10,000 a month. Google also asks for a model provider that [neither keeps nor trains on](https://cloud.google.com/maps-platform/terms/maps-service-terms) its results. [Compare them](models.md#providers).

## The calendar

One Google Calendar that the family shares. Mamilou reads it, and each change waits for an approval. It invites nobody and sends no email.

1. In a [Google Cloud](https://console.cloud.google.com) project, enable the **Google Calendar API**. Use a personal account, as a company's often forbids the next step.
2. Under **IAM & Admin > Service Accounts**, create a service account without a role. In its **Keys**, choose **Add key > Create new key > JSON**.
3. In [Google Calendar](https://calendar.google.com), open the calendar's **Settings and sharing**. Share it with the service account's address, with **Make changes to events**. Copy the **Calendar ID**, under **Integrate calendar**.
4. Under **Family calendar**, paste the whole JSON file and the calendar's ID. Then delete the file.

## A voice

Answers can be read aloud without any of this, by the device's own voice, in English and French. For dictation, and a better voice, write these two lines in `.env`, then run `docker compose up -d`:

=== "Mistral"

    ```ini title=".env"
    TRANSCRIPTION='{"baseUrl":"https://api.mistral.ai/v1","model":"voxtral-small-transcribe-3","keyVariable":"MISTRAL_API_KEY","pricePerMinute":0.004}'
    SPEECH='{"baseUrl":"https://api.mistral.ai/v1","model":"voxtral-mini-tts-3","voice":"gb_jane_neutral","keyVariable":"MISTRAL_API_KEY","pricePerMillionCharacters":16}'
    ```

    A voice has one accent, whatever it reads. Some others: `en_paul_neutral`, `fr_marie_neutral`, `voice_481` in German, `voice_483` in Spanish, `voice_482` in Italian, `voice_480` in Portuguese, `voice_3145` in Dutch.

=== "OpenAI"

    ```ini title=".env"
    TRANSCRIPTION='{"baseUrl":"https://api.openai.com/v1","model":"whisper-1","keyVariable":"OPENAI_API_KEY","pricePerMinute":0.006}'
    SPEECH='{"baseUrl":"https://api.openai.com/v1","model":"tts-1","voice":"alloy","keyVariable":"OPENAI_API_KEY","pricePerMillionCharacters":15}'
    ```

Each uses the key that `keyVariable` names, and counts what it costs with the price you write.

## Any MCP server

Mamilou takes any remote MCP server on a public `https://` address. It refuses one on your home network.

Under **Add a connector**, give its name, its address, and one sentence that says what it is for: Mamilou reads it to know when to use it. Then say whose it is:

- **The family's**: one key, for every conversation.
- **Each person's**: everyone connects their own account, for their private conversations and their own scheduled tasks. If they sign in to it, Mamilou needs its own address. Write it in `.env`, then run `docker compose up -d`:

    ```ini title=".env"
    APP_URL=https://mamilou.example.com
    ```

**Read the server** lists its tools. Choose what each may do, and confirm.

## What each tool may do

| Mode | What happens |
| --- | --- |
| **Always** | Mamilou uses it without asking |
| **Auto** | A second look, apart from the conversation, checks that the person asked for it. If in doubt, it is refused or asks |
| **Ask** | A card shows what would be sent, and waits |
| **Never** | Mamilou doesn't have it |

A good rule: **Always** for what only reads, **Ask** for what changes, sends or pays. Each person can be stricter for themselves in **Settings > Connectors**, never looser than you. The **+** menu turns a connector off for one conversation.
