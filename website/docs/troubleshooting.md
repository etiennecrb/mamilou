---
description: A container restarts, the page doesn't open, someone can't get in, or an answer is an error. What each message means.
icon: lucide/life-buoy
---

# Troubleshooting

Start with what runs, and with what the app last said:

```bash
cd ~/mamilou
docker compose ps --format 'table {{.Name}}\t{{.Status}}'
docker logs --tail 20 mamilou-app
```

When all is well, the log has a line that starts with `mamilou listening on`.

## A container restarts

Mamilou stops when a setting is wrong, and its log says which one. Correct `.env`, then run `docker compose up -d`.

| In the log | What to do |
| --- | --- |
| `OWNER_EMAIL must …` | Write your address, with an `@`. With GitHub at Tailscale, it is `your-name@github` |
| `FAMILY must be email addresses` | The message shows the one with a typo |
| `TZ must be an IANA time zone` | Such as `Europe/London` |
| `MODELS must be JSON` | One line, between single quotes. [Copy it again](install.md#3-fill-in-env) |
| `… which is no "provider/modelId" of the catalog` | A typo, or a model newer than your Mamilou. [List the names it knows](models.md#the-models-line) |
| `… runs on …, which has no key` | Add that provider's key |
| `CONNECTOR_KEY must be set`, `CLIQUET_EMBED_TOKEN must be set` or `CLIQUET_SECRET_KEY is required` | [Generate the three secrets](install.md#3-fill-in-env) |
| `SIGN_IN=access needs ACCESS_TEAM and ACCESS_AUD` | One of the two is empty |
| `ACCESS_TEAM is the team's name` | Only its first part, without `.cloudflareaccess.com` |
| `Provided Tunnel token is not valid` | Copy the token again, whole. It starts with `eyJ` |
| `Could not lookup srv records` | No internet. The tunnel tries again by itself |

`mamilou-tailscale-1` can say `Up` while it starts over and over. Ask Tailscale itself:

```bash
docker compose exec tailscale tailscale status
```

`Logged out.` means that the auth key is refused, or that the machine can't reach Tailscale. Write a new key in `.env`, then run `docker compose up -d`.

`container name "mamilou-app" is already in use` means that `COMPOSE_PROFILES` has both ways in, or changed from one to the other. Keep one, run `docker compose --profile '*' down`, then `docker compose up -d`.

## The page doesn't open

After each change in `.env`, run `docker compose up -d`.

=== "Tailscale"

    1. Is Tailscale on, on the device you use, with an account of your tailnet?
    2. Did Tailscale [take the auth key](#a-container-restarts)?
    3. Does it answer `502` after an [update](update.md)? The update stopped half way. Run `docker compose up -d --build`, as a restart isn't enough.
    4. Restart both containers with `docker compose restart`. When Tailscale's restarts alone, after a cut, Mamilou stays on a network that is gone. This is a known bug.
    5. On the [Machines page](https://login.tailscale.com/admin/machines), is `mamilou` there and connected? If it says **Expired**, choose **Temporarily extend key**, then **Disable key expiry**.
    6. On the [DNS page](https://login.tailscale.com/admin/dns), are **MagicDNS** and **HTTPS Certificates** on?

=== "Cloudflare Access"

    | What you see | What to do |
    | --- | --- |
    | `Error 1033` | The tunnel isn't connected. If the log says `No CLOUDFLARE_TUNNEL_TOKEN is set`, write the token |
    | `502 Bad Gateway` | The tunnel's route must go to `http://localhost:8080` |
    | No secure connection | Cloudflare can take a day to prepare https for a new domain |
    | `Forbidden`, after you signed in | `ACCESS_TEAM` or `ACCESS_AUD` is wrong |
    | `Forbidden`, without a sign-in page | The application and the tunnel's route have different addresses |
    | A new code every day | Set the application's **Session Duration** to one month |
    | "Couldn't send", though the internet works | The sign-in ended while the page was open. Reload, and sign in: what you typed is still there |

## Someone can't get in

=== "Tailscale"

    **"You're not in this family"** shows the address they signed in with. Add that one to `FAMILY`, then run `docker compose up -d`. If it is you, correct `OWNER_EMAIL` instead: in `FAMILY`, you would lose the administrator's pages.

    **The page doesn't open:** Tailscale must be on, with the account you invited. A phone keeps [only one VPN](https://tailscale.com/docs/reference/faq/other-vpns) on at a time.

=== "Cloudflare Access"

    **No code comes:** the page says that it sent one even when it didn't. Compare the address they typed with the one in the policy, then look in their spam.

    **"That account does not have access":** the code is wrong, or older than 10 minutes. Only the last one sent works.

## An answer is an error

| The number | What it means |
| --- | --- |
| `401` | The provider refuses the key |
| `402` or `429` | No credit left, a limit reached, or too many requests |
| `500` or more | The provider has a problem |

Correct it, and run `docker compose up -d` if that was in `.env`. Then choose **Ask again** under the message. If Mamilou repeats your words, or talks about "faux", `MODELS` is empty, or is there twice and the last one is empty.

## The apps can't be reached

Cliquet may still be starting. If it lasts, read its log, then restart:

```bash
docker logs --tail 20 mamilou-cliquet-1
docker compose restart
```

## Remove Mamilou

This deletes everyone's data for good:

```bash
docker compose down -v
docker ps -aq --filter label=cliquet.sandbox=1 --filter name=mamilou-cliquet- | xargs -r docker rm -f
docker volume ls -q | grep '^mamilou' | xargs -r docker volume rm
```

Then delete the folder, and the machine in Tailscale, or the tunnel and the application in Cloudflare.

## Still stuck

[Open an issue](https://github.com/etiennecrb/mamilou/issues) with what you did, what you saw, and the end of the log. Issues are public, so take out names, addresses and keys.

The steps in other companies' consoles follow their own help pages of December 2026, and we didn't go through them all. If one has changed, tell us there too.
