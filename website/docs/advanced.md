---
description: Put Mamilou behind your own sign-in proxy, on rootless Docker, without apps or without compose.yaml, and manage Cliquet, the apps service.
icon: lucide/wrench
---

# Other setups

When the usual installation isn't the one you want.

## Your own sign-in proxy

Mamilou takes the person's email address from a header, set by a proxy you already run:

| Proxy | Header |
| --- | --- |
| Authelia | `Remote-Email` |
| Authentik | `X-authentik-email` |
| oauth2-proxy, in front of Mamilou | `X-Forwarded-Email` |
| oauth2-proxy, behind nginx's `auth_request` | `X-Auth-Request-Email`, with `--set-xauthrequest` |
| Tailscale Serve, outside `compose.yaml` | `Tailscale-User-Login` |

If your web server only asks the proxy who the person is, as with Authelia, it must copy the header onto the request that it sends to Mamilou.

`compose.yaml` has no profile for this, so write your own service, with these variables:

```ini title="The app's environment"
SIGN_IN=header
IDENTITY_HEADER=Remote-Email
TRUSTED_PROXIES=172.30.0.2
OWNER_EMAIL=alex@example.com
FAMILY=sam@example.com
```

!!! warning "Whoever reaches Mamilou without the proxy can pass for anyone"

    Only the proxy may connect from the addresses in `TRUSTED_PROXIES`, and it must replace the header when someone sends it themselves. Never put your tailnet's addresses there, and don't publish Mamilou's port.

    If Tailscale runs in a container, or with `--tun=userspace-networking`, a device can reach `127.0.0.1` there without going through Serve. Set `HOST=127.0.0.2`, and have Serve connect to that address, as `compose.yaml` does.

`TRUSTED_PROXIES` takes addresses and ranges, with commas between them. Run one app only on the volume `mamilou_data`: SQLite takes one writer. Your service needs [other settings](#without-composeyaml) too.

## Rootless Docker

Mamilou holds the Docker socket, which is root on an ordinary Docker. Rootless, it is only one user of the machine. We ran Mamilou this way, apps included. We didn't check that its memory limits hold: Docker says [what they need](https://docs.docker.com/engine/security/rootless/tips/).

1. Make a user who has nothing else, with `sudo adduser mamilou`.
2. Give it 1,000,000 subordinate IDs, as each conversation runs as a user of its own. In `/etc/subuid` and `/etc/subgid`:

    ```text title="/etc/subuid and /etc/subgid"
    mamilou:200000:1000000
    ```

    Start higher if another line uses this range. If it is too small, Mamilou starts, then fails to open a file.

3. Sign in as `mamilou`, without `su` or `sudo`, and [install rootless Docker](https://docs.docker.com/engine/security/rootless/), started with the machine.
4. [Install Mamilou](install.md) as this user, with the path that `echo /run/user/$(id -u)/docker.sock` prints:

    ```ini title=".env"
    HOST_DOCKER_SOCKET=/run/user/1001/docker.sock
    ```

An ordinary Docker with `userns-remap` needs the same IDs, for the user that it names. We haven't tried it.

Podman 4.9 and 5.7 don't work: Mamilou shows each conversation only its own folder of a volume, which they can't do.

## Commands in a Fly Sprite { #commands-elsewhere }

Mamilou can run its commands in a [Sprite](https://fly.io/sprites/), a virtual machine at Fly, instead of containers on your Docker. It then needs no Docker socket, and a command that broke out would find the files of other conversations, but neither your keys nor your database. In return, Fly holds the files that commands work on. The apps service still needs the socket.

1. [Install Fly's `sprite` command](https://docs.fly.io/sprites/cli/installation), and sign in with `sprite login`.
2. Make a Sprite, with the programs that commands use. A new one takes about three minutes:

    ```bash
    scripts/sprite.sh bootstrap my-sprite
    scripts/sprite.sh check my-sprite
    ```

3. Make a token in Fly's dashboard, under **Sprites > Tokens**, and write it in `.env` as `SPRITES_TOKEN`. Then make this file, which Docker Compose adds to `compose.yaml`, and run `docker compose up -d`:

    ```yaml title="compose.override.yaml"
    services:
      app-tailscale: # or app-cloudflare
        volumes: !override
          - data:/data
        environment:
          DOCKER_SOCKET: ""
          SPRITES_TOKEN: ${SPRITES_TOKEN}
          SPRITE_NAME: my-sprite
    ```

Docker Compose accepts this file, but we haven't tried it with a real Sprite.

Each conversation is a user of its own there, without network, and sees only its own files. They share the Sprite's memory and processor.

Give each database a Sprite of its own, a restored copy included, or it opens the files of the other one. No backup has these files.

## The apps service

The family's apps live in [Cliquet](https://github.com/etiennecrb/cliquet), a second container that only Mamilou reaches, in its [embed mode](https://github.com/etiennecrb/cliquet/blob/main/website/docs/guides/self-hosting/embed.md). Nobody signs in to it. It keeps each app's data and its versions, and runs each person's apps in a container of their own.

### Without apps

Lists then stay in notes, and the machine needs less memory. Run `docker compose down`, then change two lines:

```ini title=".env"
COMPOSE_PROFILES=tailscale
CLIQUET_URL=
```

Then start again, and remove the apps' containers. Their data stays.

```bash
docker compose up -d
docker ps -aq --filter label=cliquet.sandbox=1 --filter name=mamilou-cliquet- | xargs -r docker rm -f
```

### Keep an app of someone who leaves

Every app a person owns goes with them. Copy it to the family first, with its data but without its history. Find the person's short name, then their apps. It is the part of their address before the `@`, sometimes with a few characters added:

```bash
docker compose exec -u nonroot cliquet ls /data/apps
docker compose exec -u nonroot cliquet ls /data/apps/sam
```

Then copy the one you want, here `sam/shopping` to `family/shopping`:

```bash
docker compose exec cliquet sh -c 'exec setpriv --reuid=nonroot --regid=nonroot --groups="$(id -g nonroot),$(stat -c %g /var/run/docker.sock)" -- "$@"' cliquet cliquet-server import /data/apps/sam/shopping --owner family --name shopping
```

The **Apps** page shows the copy, marked **By the family**. Open it, to see that its data is there. If the family already has an app of that name, give another one after `--name`. From then on, nobody should use the first app, as the copy doesn't follow it.

### Bring an app from another Cliquet

There, open the app, then **Overview**, **Data**, and **Download the app**. Unzip it on Mamilou's machine, here in `~/running`, and import it:

```bash
docker compose cp ~/running cliquet:/tmp/running
docker compose exec cliquet sh -c 'exec setpriv --reuid=nonroot --regid=nonroot --groups="$(id -g nonroot),$(stat -c %g /var/run/docker.sock)" -- "$@"' cliquet cliquet-server import /tmp/running --owner family --name running
```

### Another version of Cliquet

`compose.yaml` pins the commit that Mamilou was tested with, in two places. Change both to the same one, compare the `cliquet` service with [Cliquet's own](https://github.com/etiennecrb/cliquet/tree/main/docker) at that commit, [back up](backup.md), then:

```bash
docker compose up -d --build
docker ps -aq --filter label=cliquet.sandbox=1 --filter name=mamilou-cliquet- | xargs -r docker rm -f
```

Git then refuses an [update](update.md) that changes this file too. Before you take it, put the file back with `git checkout compose.yaml`, and see if you still need a version of your own.

## Without compose.yaml

`compose.yaml` gives these to the app itself, so they aren't in `.env`. Set them yourself if you run Mamilou another way, with [those of `.env`](settings.md).

| Setting | What it does |
| --- | --- |
| `SIGN_IN` | `access` for Cloudflare Access, `header` for a proxy, Tailscale Serve included. Without it, everyone is the administrator, so the image refuses to start |
| `IDENTITY_HEADER` | With `header`: the one that holds the person's email address |
| `TRUSTED_PROXIES` | With `header`: the addresses that the proxy connects from |
| `HOST` | The address it listens on. `127.0.0.1` if it is empty, `0.0.0.0` in the image |
| `PORT` | The port it listens on, `8080` if it is empty |
| `DATA_DIR` | The folder of the database and the files. `data` if it is empty, `/data` in the image |
| `DOCKER_SOCKET` | Where Docker's socket is, to run commands in containers: in the image, where you mounted it. Without it, or a Sprite, Mamilou runs none |
| `SANDBOX_IMAGE` | The image of those containers, `mamilou-sandbox:latest` if it is empty. Docker never downloads it |
| `SANDBOX_NAME` | What their names and their volumes' names start with, `mamilou` if it is empty. A second Mamilou on the same Docker needs its own |
| `SPRITES_TOKEN` | [A Fly Sprite](#commands-elsewhere), in place of `DOCKER_SOCKET` |
| `SPRITE_NAME` | The name of that Sprite |

The two images come from the repository. The first one runs the tunnel too, when it has `CLOUDFLARE_TUNNEL_TOKEN`:

```bash
docker build -f docker/Dockerfile -t mamilou .
docker build -f docker/sandbox.Dockerfile -t mamilou-sandbox:latest .
```
