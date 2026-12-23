# Configuration

Mamilou reads its configuration from the environment. The [README](../README.md#try-it) runs it with none.

## Locally

- **Two people locally:** open the app on `localhost` and on `marie.localhost`. Any `<name>.localhost` is the person `<name>@localhost`, in a browser that sends those names to your machine, as Chrome does.
- **Start over:** stop the app and delete `./data`.
- **The real services:** set the variables below in the app's environment. For the shell, `scripts/sprite.sh new` makes a throwaway Sprite to name in `SPRITE_NAME`, with the `sprite` CLI logged in; the script's header says how Sprites are made and checked. Or use [Docker](#the-shell-on-docker) on your own machine, with a `SANDBOX_NAME` of the instance's own.

## Variables

| Variable | Default | Meaning |
|---|---|---|
| `ASSISTANT_NAME` | `Mamilou` | What the family calls the assistant, in the interface, the installed app's name, notifications and her prompt: up to 40 letters, digits, spaces and the marks a name has. French copy writes it after « de » and « à », so a name that starts with a vowel reads « de Amélie » |
| `MODELS` | `faux/faux-1` | The models, as JSON: named entries and the entry of each role ([how to write it](#models)). Without it, the local fake model answers |
| `CONNECTOR_KEY` | — | 32 bytes, base64 (`openssl rand -base64 32`): the keys the owner types in the catalog, each person's own keys to [their connectors](#connectors), and each person's sign-ins, are sealed with it. Without it none can be typed or made; losing it loses them all |
| `APP_URL` | — | The app's own https address, such as `https://mamilou.example.com` (`http://127.0.0.1:<port>` locally): where a connector's sign-in comes back. Without it no connector takes each person's sign-in; each person's own key needs only `CONNECTOR_KEY` |
| The provider's own key | — | Required for each provider an entry of `MODELS` uses, such as `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `FIREWORKS_API_KEY`. Without it the start stops and names the variable |
| `TRANSCRIPTION` | — | Dictation: an OpenAI-compatible transcription endpoint, as JSON ([how to write it](#dictation-and-read-aloud)). Without it there is no mic button |
| `SPEECH` | — | Read aloud's cloud voice: an OpenAI-compatible speech endpoint, as JSON ([how to write it](#dictation-and-read-aloud)). Without it read aloud uses only the device's own voices |
| `EXA_API_KEY` | — | Exa's MCP server: the web tools |
| `GOOGLE_MAPS_API_KEY` | — | Google's Maps Grounding Lite MCP server: places, weather and routes ([how to make it](#the-google-keys)) |
| `GOOGLE_MAPS_EMBED_KEY` | — | The Maps Embed key maps are drawn with. It reaches the browser: restrict it to that API and the app's domain |
| `GOOGLE_CALENDAR_KEY` | — | A Google service account's JSON key, on one line: the family calendar ([how to make it](#the-google-keys)) |
| `GOOGLE_CALENDAR_ID` | — | Required with `GOOGLE_CALENDAR_KEY`: the calendar's ID, shared with the service account with "Make changes to events" |
| `SPRITES_TOKEN` | — | Fly Sprites token: `bash`, `read`, `write` and `edit` in a Sprite. Not with `DOCKER_SOCKET` |
| `SPRITE_NAME` | — | Required with `SPRITES_TOKEN`: this database's own Sprite, created if missing. Never share one between two databases, a restored backup included |
| `DOCKER_SOCKET` | — | The path of Docker's unix socket, such as `/var/run/docker.sock`: `bash`, `read`, `write` and `edit` in a container per conversation on that Docker ([how to set it up](#the-shell-on-docker)). Not with `SPRITES_TOKEN`. Whoever can use the socket is root on the machine, unless Docker is rootless |
| `SANDBOX_IMAGE` | `mamilou-sandbox:latest` | With `DOCKER_SOCKET`: the image the containers run, built from `docker/sandbox.Dockerfile`. Docker never pulls it |
| `SANDBOX_NAME` | `mamilou` | With `DOCKER_SOCKET`: names the volumes (`<name>-work`, `<name>-app`) and the containers (`<name>-<id>`). This database's own: another one is refused |
| `CLIQUET_URL` | — | The deployment's own [Cliquet](#the-deployments-own-cliquet), in embed mode beside the app, such as `http://cliquet:8080` on a compose network: https, or http only to a loopback or private host. Needs `CLIQUET_EMBED_TOKEN` and `CONNECTOR_KEY`. Empty, there is none, and no [family apps](#the-familys-apps) |
| `CLIQUET_EMBED_TOKEN` | — | With `CLIQUET_URL`: the secret Cliquet's embed API takes, the same value as Cliquet's own `CLIQUET_EMBED_TOKEN`, at least 32 characters (`openssl rand -hex 32`). It acts as anyone on that Cliquet. Without `CLIQUET_URL` it is not used |
| `PORT` | `8080` | Port to listen on |
| `HOST` | `127.0.0.1` | Interface to listen on; `0.0.0.0` to reach it from another device |
| `DATA_DIR` | `data/` in the app folder | The SQLite database (`app.sqlite`) and the stored files (`files/`); a relative path is read from the current directory |
| `TZ` | `Europe/Paris` | The time zone of the clock tool, the sidebar's days and the scheduled tasks |
| `SIGN_IN` | — | How each request names its person ([signing in](#signing-in)): `access`, Cloudflare Access's signed token; `header`, a header set by a proxy in front. Unset, a local instance: every request is the owner's. Anything else, or another mode's variable beside it, stops the start |
| `ACCESS_TEAM` | — | Required with `SIGN_IN=access`, and refused otherwise: the Cloudflare Access team, the start of `<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | — | Required with `SIGN_IN=access`, and refused otherwise: the Access application's Application Audience (AUD) tag |
| `IDENTITY_HEADER` | — | Required with `SIGN_IN=header`, and refused otherwise: the header the proxy names the person in, such as `Remote-Email` |
| `TRUSTED_PROXIES` | — | Required with `SIGN_IN=header`, and refused otherwise: the addresses or CIDR ranges the proxy connects from, comma-separated, such as `127.0.0.1,::1`. A request from any other address is refused |
| `FAMILY` | — | With `SIGN_IN=header` only: the other people let in, by email address, comma-separated. The owner is always in. Anyone else the proxy names gets a page that says they are not in this family. Take an address out before [removing its person](#removing-a-person): the app refuses to remove someone still listed |
| `OWNER_EMAIL` | `me@localhost` | The owner's address, as the sign-in gives it: whose every request is locally, and whose are the things from before Mamilou knew people. Required with `SIGN_IN`. Changed, the owner's things go to the new address at the next start: their notes, projects, schedules and conversations, their name, their devices for notifications, their cap and this month's spend, and their account in Cliquet, with their list of apps and those they hid, unless the new address has its own. That account keeps its login and address in Cliquet. The owner cannot be [removed](#removing-a-person): this is how the owner changes. Also the contact Wikimedia's policy asks for (without it Commons allows 10 requests a minute instead of 200). Printable ASCII with one `@` and no parentheses, or the start stops |
| `CLOUDFLARE_TUNNEL_TOKEN` | — | The Docker image only ([how](#signing-in)): the Cloudflare Tunnel's token. Set, the image runs the tunnel's connector beside the app, and `SIGN_IN` must be `access`. Unset, the app runs alone, and `SIGN_IN` must be `header` or `access`. The app never sees it |

## Models

`MODELS` names the models the app may use, and gives each role one of them. In the composer, a person picks which entry answers each conversation, from a menu that shows only when there are two entries or more:

```json
{
  "models": {
    "cheap":    { "model": "fireworks/<model-id>", "thinking": "low" },
    "precise":  { "model": "anthropic/<model-id>", "thinking": "high" },
    "frontier": { "model": "openai/<model-id>" }
  },
  "default": "precise",
  "guard": "frontier",
  "light": "cheap"
}
```

- **Entries.** Their names are yours, and what the family reads in the composer's menu, so name them for what they do, such as `Normal`, `Thorough` or `Quick`. `model` is `provider/<model-id>` from the pinned `pi-ai` catalog, with any of its providers. `faux/<id>` is the local fake, under any ID, such as `faux/faux-1`, and its answers say which: any role but `guard` when an entry is real.
- **Thinking.** `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`, and `max` when left out. pi-ai lowers it to what the model offers. It shapes the conversations only, and goes with the entry a person picks. The guard and the one-shot requests always think as little as the model allows: not at all when it can stop thinking, else at its lowest level.
- **`default`**, required: every new conversation, and every conversation nobody switched to another entry.
- **`guard`**: judges each call of a tool on auto mode. A stronger model than the chat's may be worth it.
- **`light`**: the one-shot requests, namely titles, tool labels, file descriptions, step recaps and tidied sentences.
- `guard` and `light` fall back to `default` when left out.
- In one line, as an environment variable takes it: `MODELS='{"models":{"main":{"model":"anthropic/<model-id>"}},"default":"main"}'`.

The start stops with an error when `MODELS` is not JSON of this shape, when a role names a missing entry, when an entry's model is not in the catalog or its thinking is not a level, and when the provider of an entry's model has no key, an entry no role uses included.

A change applies at the next start, and a pick in the composer from the conversation's next message sent while no answer runs: one sent during an answer waits for it on its entry. A conversation keeps its entry by name, so a changed entry moves its conversations with it. A conversation whose entry was taken out runs on `default`, and goes back to the entry if it comes back. When a conversation goes on with another entry, its transcript says so before the message that went out on it.

Models known to work well:

- `fireworks/accounts/fireworks/routers/deepseek-flash-latest`, which a deployment runs.

### What the models cost

The owner's usage page (Settings, You, Family usage and limits) counts what the family's usage costs, in US dollars: each model request at its model's price in the pinned `pi-ai` catalog, from the tokens the provider reports, and each dictation and cloud read aloud at the price its own setting gives ([`TRANSCRIPTION` and `SPEECH`](#dictation-and-read-aloud)). The conversations, the scheduled tasks, the one-shot requests and the voices are all counted. It is an estimate: it can drift from the provider's bill, as prices and discounts change, and it does not count the same key used anywhere else. The owner sets the warning in a conversation, a conversation's ceiling, the monthly budget and the monthly caps there.

So also set a spend limit in the provider's console as a backstop, such as the Anthropic Console's monthly spend limit. The app's caps stop the family's next messages; only the provider's limit holds whatever happens.

## Dictation and read aloud

A mic button in the composer turns speech into text, which lands in the composer for the person to check before sending. **Read aloud**, in an answer's menu, reads the answer out. Dictation is off until `TRANSCRIPTION` is set. Read aloud works with no setting, and `SPEECH` gives it a cloud voice.

**Read aloud with no setting** uses only the voices that run on the device, never a browser's online voices, so the text stays on the device. A device with no voice of its own for the answer's language shows no Read aloud.

**Dictation** needs `TRANSCRIPTION`, an OpenAI-compatible transcription endpoint (`POST <baseUrl>/audio/transcriptions`). The browser sends the recording to Mamilou's server, which sends it on to the provider and gives the page back the text. The model detects the language spoken. A recording stops at 5 minutes, and the server refuses one over 10 MB.

```json
{
  "baseUrl": "https://api.mistral.ai/v1",
  "model": "voxtral-small-transcribe-3",
  "keyVariable": "MISTRAL_API_KEY",
  "pricePerMinute": 0.004
}
```

- **`baseUrl`**, required: the endpoint's base, before `/audio/transcriptions`. https, or http only to a loopback or private host, such as a Whisper beside Mamilou in Docker. No user name, password or query in it.
- **`model`**, required: the model, as the provider names it.
- **`keyVariable`**: the name of the variable that holds the key, in capitals, such as `MISTRAL_API_KEY`. The key itself goes in that variable, never in this JSON. Leave it out for a server that takes no key.
- **`pricePerMinute`**, required: what an audio minute costs, in US dollars. Each recording is counted at the seconds the provider reports, else at the length the page measured, at most 5 minutes.

**The cloud voice** needs `SPEECH`, an OpenAI-compatible speech endpoint (`POST <baseUrl>/audio/speech`). The page sends an answer's text to Mamilou's server in pieces, a short first one so the audio starts soon and then about 1,000 characters each, asking for the next only while one plays. The server asks the provider for each, and the page plays the audio. Everyone hears the same `voice`. With it, Read aloud shows even on a device with no voice of its own. When a request fails, or a limit is reached, the device's own voice reads the rest, when it has one for the answer's language; otherwise the reading stops and says why. The provider answers the audio as MP3, as its bytes or as base64 in JSON (`{"audio_data": …}`, as Mistral does).

```json
{
  "baseUrl": "https://api.mistral.ai/v1",
  "model": "voxtral-mini-tts-3",
  "voice": "fr_marie_neutral",
  "keyVariable": "MISTRAL_API_KEY",
  "pricePerMillionCharacters": 16
}
```

`baseUrl`, `model` and `keyVariable` are as above. **`voice`**, required, is one of the provider's voices, as its API names it, and **`pricePerMillionCharacters`**, required, what a million characters cost, in US dollars. A voice speaks every language with its own accent, so pick one in the family's language.

Each is written on one line, as an environment variable takes it. Some that work:

- **Mistral**, hosted in the EU: the examples above, with `MISTRAL_API_KEY` set and billing on in its console. For dictation, Voxtral Small Transcribe 3 at about $0.004 an audio minute, or `voxtral-mini-transcribe-3` at about $0.0035; both take the WebM of Chrome and Firefox and the MP4 of Safari. For the voice, Voxtral Mini TTS 3 at about $16 a million characters. `GET https://api.mistral.ai/v1/audio/voices` lists its voices, each named by its `slug`, such as the French `fr_marie_neutral`.
- **OpenAI**: `TRANSCRIPTION='{"baseUrl":"https://api.openai.com/v1","model":"whisper-1","keyVariable":"OPENAI_API_KEY","pricePerMinute":0.006}'`, and `SPEECH='{"baseUrl":"https://api.openai.com/v1","model":"tts-1","voice":"alloy","keyVariable":"OPENAI_API_KEY","pricePerMillionCharacters":15}'`.
- **A Whisper of your own** that speaks the same API, such as [speaches](https://github.com/speaches-ai/speaches) (formerly faster-whisper-server) or whisper.cpp's server, beside Mamilou in Docker, with no key: `TRANSCRIPTION='{"baseUrl":"http://whisper:8000/v1","model":"Systran/faster-whisper-small","pricePerMinute":0}'`, with the server's own address and model name.

Not Fireworks: it serves no audio model, and its audio host refuses a Fireworks key.

Prices change: check the provider's current prices, and set each setting's own. The [usage page](#what-the-models-cost) counts dictation and the cloud voice at them, against the same budget and caps as the models. A request a limit refuses never reaches the provider.

The start stops when either setting is not JSON of its shape, has a key not listed here, misses a required one or has one of the wrong type, when `baseUrl` is not https (or http to a private host), and when `keyVariable` names a variable that is unset or empty. No error quotes what could be the key.

**Before turning dictation on, check the provider's terms**: how long it keeps the audio, and whether it trains on it. Mistral, for one, offers zero data retention on request to its support, and a setting in its console to keep your data out of training. A Whisper of your own keeps the audio off third parties entirely. The same goes for `SPEECH`, which receives the answers read aloud. Mamilou stores neither the audio nor its text, and logs neither: [the trust model](../website/docs/trust-model.md#notifications-and-outside-services) says where each goes.

## Signing in

The app holds no passwords. Something in front of it signs people in, and `SIGN_IN` says what. [The trust model](../website/docs/trust-model.md#who-someone-is) says what each mode guarantees.

**Cloudflare Access.** `SIGN_IN=access`, with `ACCESS_TEAM`, `ACCESS_AUD` and `OWNER_EMAIL`. Access's policy says who comes in. Each request is the person Access's signed token names, and one without a token is refused. An Access deployment from before `SIGN_IN` must add `SIGN_IN=access` before upgrading: without it, the start stops.

**A proxy that signs people in.** `SIGN_IN=header`, with `IDENTITY_HEADER`, `TRUSTED_PROXIES`, `OWNER_EMAIL` and, for everyone else, `FAMILY`. The header must hold an email address. It is believed only on a connection from an address in `TRUSTED_PROXIES`, never from `X-Forwarded-For` or any other header. So the app must be reachable only through the proxy: keep it on `127.0.0.1` behind a proxy on the same machine, or on a network only the proxy reaches. Trust only the proxy that sets the header, never something else that connects from the same address: not cloudflared's loopback, nor Fly's private network range, or whoever reaches the tunnel or another Machine of the organisation could name anyone. For that reason the Docker image allows only `SIGN_IN=access` when it runs a Cloudflare Tunnel connector. The header each proxy sets:

| Proxy | `IDENTITY_HEADER` |
|---|---|
| Tailscale Serve | `Tailscale-User-Login` |
| Authelia | `Remote-Email`, which the proxy in front copies from Authelia's answer, as Authelia's guide for each proxy shows |
| Authentik's proxy provider | `X-authentik-email` |
| oauth2-proxy, in front of the app | `X-Forwarded-Email`, sent with `--pass-user-headers`, on by default |
| oauth2-proxy, behind nginx's `auth_request` | `X-Auth-Request-Email` (with `--set-xauthrequest`), which nginx must copy onto the request it sends the app |

**With Tailscale.** Only `tailscale serve` sets the header, for a person signed in to the tailnet, not for a tagged device or a Funnel request. Keep the app on loopback, the default `HOST`, with these variables:

```bash
SIGN_IN=header
IDENTITY_HEADER=Tailscale-User-Login
TRUSTED_PROXIES=127.0.0.1
OWNER_EMAIL=you@example.com
FAMILY=partner@example.com
```

Then `tailscale serve --bg 8080` serves the app's port to the tailnet over https.

Should the app listen on its tailnet address too (`HOST=0.0.0.0`), a request that reaches it there carries no header and is refused. Never put the tailnet's addresses in `TRUSTED_PROXIES`: every device on the tailnet could then name anyone.

**The Docker image.** `docker/Dockerfile` runs the app, and a Cloudflare Tunnel connector beside it only when `CLOUDFLARE_TUNNEL_TOKEN` is set. With the tunnel, `SIGN_IN` must be `access`: anyone may reach the tunnel, so unset or `header` stops the start. Without the token, the app runs alone, and `SIGN_IN` must be `header` or `access`: unset, the start stops, since whoever reached the port would be the owner. The image listens on every interface (`HOST=0.0.0.0`) for Fly's health check. In header mode, the app's port must then be reachable only by the proxy: never publish it to the internet. In access mode, the app checks Access's signed token on every request, whatever the route.

With Tailscale, run the app in the network of a Tailscale container, where `tailscale serve` reaches it over loopback. `HOST=127.0.0.1` keeps it there. Put an auth key from Tailscale's admin console in a file outside the repository, such as `~/tailscale.env` holding `TS_AUTHKEY=tskey-auth-...`. A one-off key is enough: the container keeps its sign-in in its state volume.

```bash
docker build -f docker/Dockerfile -t mamilou .
docker run -d --name tailscale -v tailscale:/var/lib/tailscale --env-file ~/tailscale.env \
  -e TS_STATE_DIR=/var/lib/tailscale -e TS_HOSTNAME=mamilou tailscale/tailscale
docker run -d --name mamilou --network container:tailscale -v mamilou:/data -e HOST=127.0.0.1 \
  -e SIGN_IN=header -e IDENTITY_HEADER=Tailscale-User-Login -e TRUSTED_PROXIES=127.0.0.1 \
  -e OWNER_EMAIL=you@example.com -e FAMILY=partner@example.com mamilou
docker exec tailscale tailscale serve --bg 8080
```

### Removing a person

When someone leaves the family, the owner removes them on the usage page, after typing their address again. The [trust model](../website/docs/trust-model.md#when-someone-leaves) says what is deleted, what becomes the owner's and what stays. Their private things are handed to nobody, and nothing comes back. In this order:

1. **Keep what the family needs.** Their private notes, projects, conversations and tasks are deleted: have them give to the family, while they can still sign in, what should stay. Their account in Cliquet goes with every app it owns, those they shared with the family included. To keep one, [copy it to the `family` account](#keeping-an-app-of-someone-who-leaves) first.
2. **Close the door.** Removing bars nobody: the sign-in decides who comes in, and the same address, signing in again, is a new person. With Cloudflare Access, take the address out of the application's policy. Behind a proxy, take it out of `FAMILY` and start the app again, and out of the proxy where it has a list of its own. With `SIGN_IN=header`, the app refuses to remove someone `FAMILY` still lists.
3. **Remove them** on the usage page.

When Cliquet can't be reached, the person is removed all the same, and their account there is deleted later: the app tries again at each start and each night, until Cliquet confirms it.

## The Google keys

**Maps.** `GOOGLE_MAPS_API_KEY`: in a Google Cloud project with billing, enable the Maps Grounding Lite API (`mapstools.googleapis.com`), then create an API key restricted to it. Each search, weather or route request is billed. Google allows Maps results only with a model provider that neither stores them nor trains on them: check the model's terms first.

`GOOGLE_MAPS_EMBED_KEY` reaches the browser, in each map's URL: make it a key of its own, restricted to the Maps Embed API (`maps-embed-backend.googleapis.com`) and to the app's website, plus `http://127.0.0.1:<port>` for a local instance on a fixed `PORT`. Embed requests are free.

**The family calendar.** The app reaches the Calendar API as a service account (`src/agent/google-calendar.ts`), because Google's Calendar MCP server takes only a person's sign-in. The account sees only the calendars shared with it, and Google lets it invite nobody.

1. In a Google Cloud project of your own, enable the **Google Calendar API** (`calendar-json.googleapis.com`).
2. **IAM & Admin → Service accounts → Create service account**, with no role, then **Keys → Add key → JSON**. Keep the file outside the repository: `.gitignore` and `.dockerignore` refuse `key.json` and Google's `<project>-<12 hex>.json` names in case.
3. In Google Calendar, as the calendar's owner: **Settings → the calendar → Share with specific people**, and add the service account's address with **Make changes to events**.
4. `GOOGLE_CALENDAR_ID` is the calendar's ID, under **Integrate calendar**, and `GOOGLE_CALENDAR_KEY` the key on one line (`jq -c . key.json`). Then delete the file.

The key never expires. Whoever has it can read and change that calendar, and nothing else, until it is deleted in the Cloud console.

## The shell on Docker

Without a Fly account, the shell runs on the machine's own Docker, Engine 26 or later, on x86-64 or ARM64 (a Raspberry Pi, Apple Silicon). An older one is refused. So is Podman, which doesn't work: it would show each conversation every other's files. Build the sandbox image from the repository, then set `DOCKER_SOCKET`:

```bash
docker build -f docker/sandbox.Dockerfile -t mamilou-sandbox:latest .
```

Each conversation gets a throwaway container, with 1 GB of memory and no swap, two CPUs and 1,024 processes, and its folder in the `<SANDBOX_NAME>-work` volume, which stays. A second instance on the same machine, a local copy say, needs its own `SANDBOX_NAME`.

Each conversation runs as user 100,000 plus its number. Rootless Docker, or Docker with `userns-remap`, maps only its user's subordinate IDs, 65,536 by default, which is too few: give Docker's user a range of 1,000,000 in both `/etc/subuid` and `/etc/subgid` (a line such as `alice:200000:1000000`, not overlapping another user's), then restart Docker. Rootless Docker maps a container's user _n_ to the range's _n_-th ID, so a million covers 900,000 conversations; the app says so if the range is too small.

In the Docker image, mount the socket and set `DOCKER_SOCKET` to where it is mounted: the image's app joins the socket's group by itself, so it needs no `--group-add`.

The app needs the socket, and whoever can use it is root on the machine unless Docker is rootless: the [trust model](../website/docs/trust-model.md#the-sandbox) says what that costs.

## Connectors

The owner adds a connector on the connectors page (Settings, Connectors, Manage the connectors): a remote MCP server at a public https address. Under **Whose it is**, they choose:

- **The family’s**: with a key of the family's, in the header they name, or none. Every conversation reaches it, shared ones included.
- **Each person’s**: each person connects it on their own, in Settings. It reaches only their private conversations and their own scheduled tasks. Tick how they connect, one or both:
  - **Their own sign-in**: each person signs in to the server with their own account. It needs `APP_URL` and `CONNECTOR_KEY`. For a server that does not let Mamilou register itself, type the **Client ID**, and the **Client secret** if it has one, that the server's owner gave you.
  - **Their own key**: each person types their own key in Settings, under **Your key**. Name its **Header of the key**, such as `Authorization` or `x-api-key`, and the **Word before the key**, such as `Bearer`, or leave the word empty to send the key alone. It needs `CONNECTOR_KEY`. To change the header or the word, remove the connector and add it again.

To add one each person's, the owner reads the server as themselves: with **Your own key**, or with **Sign in to read it** on its review. That becomes their own connection. A person's key is kept only once the server lists its tools with it; a key it refuses is said in Settings and not kept. Disconnect forgets a person's key or sign-in.

The owner sets each tool's mode at the review, and on the connectors page after. On a connector each person's, each person may make a tool stricter for themselves in Settings, and the stricter of the two applies ([trust model](../website/docs/trust-model.md#what-leaves-the-app)).

### An outside Cliquet

A Cliquet that is not the deployment's own is added as any connector, at its MCP endpoint's address:

- **The family’s**: with one Cliquet API token, header `Authorization`, the key `Bearer <token>`.
- **Each person’s**, by **Their own sign-in**: its endpoint names its sign-in provider, and each person signs in there with their own account. Type a client ID where the provider does not let Mamilou register one.
- **Each person’s**, by **Their own key**: each person types a Cliquet API token of their own. Header `Authorization`, word before the key `Bearer`.

Its tools that hand out access, such as `create_token` or `share_app`, are proposed on Never. Its apps never show on the Apps page or in the assistant's list of apps, and its screens are not drawn: only the deployment's own Cliquet is [the family's apps](#the-familys-apps).

## The family's apps

The family's apps live in [Cliquet](https://github.com/etiennecrb/cliquet): the deployment's own, set with `CLIQUET_URL` (below). There is nothing to type. Family apps is a built-in connector on the connectors page, where the owner sets its tools' modes. The app's pages and the assistant call it "the apps", never Cliquet, though its tools' descriptions on the connectors page may name it.

Nobody signs in to Cliquet: the app makes an account there for each person at their first need, since behind Cloudflare Access there is no list of people, and mints its tokens, kept sealed with `CONNECTOR_KEY`. Its login follows Cliquet's own rule, from the address the person signed in with: the part before the `@` and any `+`, in lower case, accents dropped, other characters as hyphens, such as `ana-k` for Ana.K+tea@example.com. A short key is added, such as `ana-k-4k2`, when that is under three characters or already taken. An address that gives none, or gives one of Cliquet's own names, gets one or two words and a key instead, such as `maple-4k2`. A login is chosen once and never changes, and one another address keeps is never given to a second. Cliquet keeps the login of a deleted account for ever: a person the owner [removed](#removing-a-person), back later with the same address, gets an account under another login. So does one whose account was deleted in Cliquet itself, as by `cliquet-server delete-account`, at their next call: that deletes the apps it owned, and keeps nobody out. When Cliquet already has a person's address under another login, as after the app's data was restored from before their account was made, that login is theirs again if Cliquet names it or the family's group has it, and no other address keeps it; else no account is made for them, with an error that names nobody. A development address such as `ana@localhost`, which Cliquet refuses, goes as `ana@localhost.invalid`.

One more account, `family` (`family@mamilou.invalid`), owns the apps built in shared conversations, and those the family had before each person had an account. Everyone is in the group `family-group`, and every app of the `family` account is shared with it under every role the app declares, so everyone in the family holds what that account holds. A person shares one of their own with the family, or stops, on the Apps page: under one role, `member` when the app has that role, else the one with the fewest functions and views, which the share's confirmation names when the app has several. Those are the family's apps. The rest are each person's own: the app offers no way to share one with a single person. The app takes someone out of Cliquet only when the owner [removes them](#removing-a-person): it deletes their account there, with every app it owns. It never deletes the `family` account.

Everyone may build apps by default. On the usage page, the owner turns it off for a person, a child say: the assistant then makes no app for them, at once, they can delete no app, their own or the family's, and their account in Cliquet loses the right to build. When Cliquet can't be reached, the switch is saved all the same, the page says so, and the app tells Cliquet again before its next call as that person, and at each start and each night, until Cliquet takes it. A person who may build chooses in Settings whether an app the assistant makes for them in their own conversations is shared with the family when it is first published, as the Apps page shares one.

Its tools follow Cliquet's. They are listed at each start, each night, when the Apps page opens, and when a call names a tool Cliquet no longer has. A tool keeps its mode, and one the app does not know starts on Never. Until a first listing works, as while Cliquet is still starting, the app lists them again on its own, after 2 seconds, then twice as long each time, up to a minute; once it works, it reads the family's apps, and tells Cliquet again who may build. Meanwhile no conversation has the apps' tools, and the assistant says the apps can't be reached, makes none, and keeps what it was asked in a note. The same endpoint has the builder's tools, which a conversation has only once it makes an app. Which account each call acts as is in the [trust model](../website/docs/trust-model.md#the-familys-apps).

Without `CLIQUET_URL` there are no family apps: no connector, no Apps page, and no apps in the prompt. A Cliquet added on the connectors page is a connector like any other ([an outside Cliquet](#an-outside-cliquet)), whose tools that hand out access, such as `create_token`, its review proposes on Never. A deployment that switched one on as The family's apps service before keeps it on, as an added connector of the family's: its tools keep their modes, but the builder's, deleting an app, the uploads and those that hand out access go to Never, since a family connector's tools go to every conversation. The owner may set them again. The modes the owner gave its tools also go to the same tools of Family apps, unless set there already. It loses its Apps page until the deployment runs its own Cliquet.

### The deployment's own Cliquet

A deployment can run its own Cliquet beside the app. Cliquet then runs in embed mode: nobody signs in to it, and only the app reaches it, on a private network. `CLIQUET_URL` is its address there, and `CLIQUET_EMBED_TOKEN` the secret both share. With that secret, the app can make an account on Cliquet for each person and act as them, so keep it as a secret, never in a file you commit. [Cliquet's guide](https://github.com/etiennecrb/cliquet/blob/main/website/docs/guides/self-hosting/embed.md) says what its embed API does.

The repository's `compose.yaml` runs one, in its `apps` profile, at `http://cliquet:8080`. With the profile, the app starts once Cliquet answers its health check, which Docker runs every 2 seconds while Cliquet starts (the compose file needs Docker Engine 26 or later, as the sandbox does); without it, the app starts alone. When Docker itself starts them again, as after the machine restarts, it waits for nothing, and the app lists Cliquet's tools again until Cliquet answers, as above. Cliquet runs its own sandboxes, a container per person, on the host's Docker, beside the app's: both hold the Docker socket, as the [trust model](../website/docs/trust-model.md#the-sandbox) says. Their containers never meet: the app's are named after `SANDBOX_NAME`, Cliquet's start with `mamilou-cliquet-`.

### Keeping an app of someone who leaves

Removing a person deletes their account in Cliquet with every app it owns, and the family loses those they had shared, with their data. Cliquet's volume holds them, not the app's database or its backups. The app has no way to give an app to another account. To keep one, copy it to the `family` account by hand, on Cliquet's machine, before removing the person.

Cliquet keeps each app in a folder of its data, `/data/apps/<login>/<app>`, with its code and its current data. `cliquet-server import` publishes a folder as a new app, here `family/<app>`:

```bash
docker compose exec -u nonroot cliquet ls /data/apps/<login>
docker compose exec cliquet sh -c 'exec setpriv --reuid=nonroot --regid=nonroot --groups="$(id -g nonroot),$(stat -c %g /var/run/docker.sock)" -- "$@"' cliquet cliquet-server import /data/apps/<login>/<app> --owner family --name <app>
```

The first line lists the person's apps; `ls /data/apps` lists the logins. The import builds the app in a sandbox, so it needs Docker's socket: the second line runs it with the socket's group, as the `cliquet` service's entrypoint runs the server. With `-u nonroot` alone it is refused.

The copy is a new app: it has the code and the data as they are then, not the history of their changes. Cliquet refuses it when the family already has an app of that name: give another with `--name`. The original stays the person's until they are removed, so have nobody change it meanwhile, or what they add is lost with it.

The app shares the copy with the family when it next reads the family's apps: at the next start, each night, or when someone opens the Apps page. Until the person is removed, the family has both apps, under the same name. A removal can't be undone: open the copy to see that its data is there, and copy Cliquet's volume. Then remove the person.
