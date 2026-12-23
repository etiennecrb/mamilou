---
description: Run Mamilou with Docker Compose, by hand or with your coding agent. What it needs, the two ways in, and the .env file.
icon: lucide/hammer
---

# Install

Mamilou runs on one Linux machine, with Docker Compose. Follow the steps, or hand them to your coding agent.

## What you need

- **A Linux machine**, x86-64, with 4 GB of memory and 20 GB of disk. ARM, macOS and Windows are untested.
- **Docker Engine 26 or later**, with Compose.
- **A key from a model provider**: Anthropic, OpenAI, Mistral, Fireworks, Google or OpenRouter. [Compare them](models.md#providers).
- **A way in**: a Tailscale account, or a domain on Cloudflare. Mamilou has no passwords of its own: what stands in front of it signs people in, and says who each one is.

??? note "Just looking? Try it on your laptop, without a key"

    With Node.js 24. A scripted model answers, and everything stays in the folder `data`.

    ```bash
    git clone https://github.com/etiennecrb/mamilou.git
    cd mamilou
    npm install
    npm run dev
    ```

    Open [localhost:8080](http://localhost:8080). In Chrome, [marie.localhost:8080](http://marie.localhost:8080) is a second person. The scripted model knows a few tricks: "Remember that Noa can't eat peanuts", "Ask me something", "Make a plan", "Schedule: say good morning".

## With a coding agent

Start your agent on that machine, and give it this:

```text title="Prompt"
Install Mamilou, a self-hosted AI assistant for families, on this machine.

- Clone https://github.com/etiennecrb/mamilou to ~/mamilou, then follow "By hand" in its website/docs/install.md, in order.
- Ask me first what you can't know: Tailscale or Cloudflare Access, the address I sign in with there, which model provider, my time zone.
- Fill in what isn't secret yourself. Then tell me, all at once, what I must do in my accounts and which lines of .env I must fill in. Never ask me to paste a key here.
- Never show a secret. Once .env has some, change it with sed and don't open it. Don't run what prints them, such as docker inspect or docker compose config.
- Don't publish any port of Mamilou.
- Set up the nightly backup of website/docs/backup.md.
- You're done when I have opened Mamilou, and it has answered me.
```

What stays yours: the accounts at Tailscale or Cloudflare and at the model provider, and the keys, which you write in `.env` yourself.

## By hand

### 1. Get the code

```bash
git clone https://github.com/etiennecrb/mamilou.git ~/mamilou
cd ~/mamilou
[ -e .env ] || cp .env.example .env
chmod 600 .env
```

`.env` holds your settings and your keys. All the commands of this guide run in `~/mamilou`.

### 2. Prepare the way in

| Way in | Tailscale | Cloudflare Access |
| --- | --- | --- |
| **You need** | An account | An account, and a domain there |
| **Your family** | Installs Tailscale on each device. A phone runs one VPN at a time | Installs nothing, and types a code received by email |
| **Open to the internet** | Nothing | The sign-in page |
| **Who could read the traffic** | Nobody | [Cloudflare](https://developers.cloudflare.com/data-localization/regional-services/http-requests/) |
| **Free for** | [6 people](https://tailscale.com/pricing) | [50 people](https://developers.cloudflare.com/changelog/post/2026-11-25-activate-pay-as-you-go-cli-mcp/), with a card on file |

You can [switch later](settings.md#switch-the-way-in), and [a proxy of your own](advanced.md#your-own-sign-in-proxy) works too.

=== "Tailscale"

    1. On the [DNS page](https://login.tailscale.com/admin/dns), turn on **MagicDNS** and **HTTPS Certificates**. The machine's name goes on the public list of certificates.
    2. On the [Keys page](https://login.tailscale.com/admin/settings/keys), generate an auth key with the default options.
    3. Write it in `.env`:

        ```ini title=".env"
        TS_AUTHKEY=tskey-auth-your-key
        ```

    `COMPOSE_PROFILES=tailscale,apps` is there already. Mamilou will answer at `https://mamilou.tail1a2b3.ts.net`, with your own tailnet's name, which is at the top of the DNS page.

=== "Cloudflare Access"

    Do it in this order, so that the address is never open without its sign-in. The steps are in the [Cloudflare dashboard](https://dash.cloudflare.com), under **Zero Trust** then **Networking**.

    1. Under **Integrations > Identity providers**, add **One-time PIN**.
    2. Under **Access controls > Policies**, add a policy that allows your family's **Emails**.
    3. Under **Access controls > Applications**, create a **Self-hosted and private** application on `mamilou.example.com`, with that policy and a **Session Duration** of one month. Copy its **Application Audience (AUD) Tag**, under **Additional settings**.
    4. Under [**Networking > Tunnels**](https://dash.cloudflare.com/?to=/:account/tunnels), create a tunnel. Skip the command it shows, as Mamilou runs the connector itself, and copy the **Tunnel token** from the **Overview** tab.
    5. On its **Routes** tab, add a **Published application**: the same address, to `http://localhost:8080`.
    6. Write it all in `.env`. `ACCESS_TEAM` is the start of `your-team.cloudflareaccess.com`.

        ```ini title=".env"
        COMPOSE_PROFILES=cloudflare,apps
        CLOUDFLARE_TUNNEL_TOKEN=your-tunnel-token
        ACCESS_TEAM=your-team
        ACCESS_AUD=your-application-tag
        ```

    Mamilou will answer at `https://mamilou.example.com`.

### 3. Fill in .env

```ini title=".env"
OWNER_EMAIL=alex@example.com
TZ=Europe/London
```

`OWNER_EMAIL` is the address you sign in with, at Tailscale or in Cloudflare Access, and makes you the administrator. If you sign in to Tailscale with GitHub, it is `alex@github`.

Then your models, and the key of each provider they use:

=== "Mistral"

    ```ini title=".env"
    MODELS='{"default":"everyday","light":"quick","models":{"everyday":{"model":"mistral/mistral-large-latest","thinking":"low"},"quick":{"model":"mistral/mistral-small-latest","thinking":"off"}}}'
    MISTRAL_API_KEY=your-key
    ```

    [Create the key](https://docs.mistral.ai/admin/identity-access/api-keys) in Mistral's Studio, and buy some credit under **Admin Panel > Billing**: without it, the key is refused.

=== "Anthropic"

    ```ini title=".env"
    MODELS='{"default":"everyday","light":"quick","models":{"everyday":{"model":"anthropic/claude-sonnet-5-5","thinking":"low"},"quick":{"model":"anthropic/claude-haiku-5-5","thinking":"off"}}}'
    ANTHROPIC_API_KEY=your-key
    ```

    Create the key on the [Claude Console](https://platform.claude.com), and buy some credit there.

=== "OpenAI"

    ```ini title=".env"
    MODELS='{"default":"everyday","light":"quick","models":{"everyday":{"model":"openai/gpt-6.1-terra","thinking":"low"},"quick":{"model":"openai/gpt-6-luna","thinking":"off"}}}'
    OPENAI_API_KEY=your-key
    ```

    Create the key on the [OpenAI platform](https://platform.openai.com), and buy some credit there.

=== "Fireworks"

    ```ini title=".env"
    MODELS='{"default":"everyday","light":"quick","models":{"everyday":{"model":"fireworks/accounts/fireworks/routers/deepseek-flash-latest","thinking":"low"},"quick":{"model":"fireworks/accounts/fireworks/routers/glm-flash-latest","thinking":"off"}}}'
    FIREWORKS_API_KEY=your-key
    ```

    [Create the key](https://docs.fireworks.ai/getting-started/quickstart) in the dashboard of Fireworks, and buy some credit there.

`.env` already has each of these lines, empty: fill them in rather than add a second one, as the last one counts. [Models and costs](models.md) explains `MODELS`, and how to write one for Google or OpenRouter. [Settings](settings.md) has every line.

Last, generate the three secrets that Mamilou keeps for itself. This only fills in those that are empty:

```bash
sed -i \
  -e "s|^CONNECTOR_KEY=\$|CONNECTOR_KEY=$(openssl rand -base64 32)|" \
  -e "s|^CLIQUET_EMBED_TOKEN=\$|CLIQUET_EMBED_TOKEN=$(openssl rand -hex 32)|" \
  -e "s|^CLIQUET_SECRET_KEY=\$|CLIQUET_SECRET_KEY=$(openssl rand -hex 32)|" \
  .env
```

### 4. Start it

```bash
docker compose up -d --build
```

The first build takes a few minutes. Wait one more, then check that everything runs:

```bash
docker compose ps --format 'table {{.Name}}\t{{.Status}}'
docker logs mamilou-app 2>&1 | grep 'mamilou listening on'
```

Every container should say `Up`, and the second command should print a line. If not, [the log names the setting to correct](troubleshooting.md#a-container-restarts).

Then check the way in, as a container can be `Up` and lead nowhere:

=== "Tailscale"

    ```bash
    docker compose exec tailscale tailscale status
    ```

    It lists `mamilou` and your other devices. `Logged out.` means that the auth key is refused, or that the machine can't reach Tailscale. Write a new key in `.env`, then run `docker compose up -d`.

=== "Cloudflare Access"

    ```bash
    docker exec mamilou-app cloudflared tunnel --metrics 127.0.0.1:9090 ready
    ```

    It prints nothing when the tunnel is connected. If it prints an error, `docker logs mamilou-app` says why.

### 5. Open it

=== "Tailscale"

    Open `https://mamilou.tail1a2b3.ts.net` on a device of your tailnet, and say hello. The first visit is slow, while Tailscale fetches the certificate.

    Then find `mamilou` on the [Machines page](https://login.tailscale.com/admin/machines), and choose **Disable key expiry** in its **⋯** menu. Without this, Tailscale signs it out after six months.

=== "Cloudflare Access"

    Open `https://mamilou.example.com`, sign in, and say hello.

- **"You're not in this family"** shows the address you signed in with. Write that one in `OWNER_EMAIL`, then run `docker compose up -d`.
- **Mamilou only repeats your words:** `MODELS` is empty.
- **Anything else:** see [Troubleshooting](troubleshooting.md).

## Next

<div class="grid cards" markdown>

- [Add your family](family.md)

    One line for each person, and a message to send them.

- [Back it up](backup.md)

    One script, every night.

- [Connect more](connectors.md)

    The web, maps, a calendar, a voice, and any MCP server.

- [Set the limits](family.md#limits)

    What each person may spend in a month.

</div>
