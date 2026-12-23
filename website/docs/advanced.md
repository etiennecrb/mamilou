---
description: Put Mamilou behind your own sign-in proxy, run it on rootless Docker, or without apps, and manage Cliquet, the apps service.
icon: lucide/wrench
---

# Other setups

When the usual installation isn't the one you want.

## Your own sign-in proxy

Mamilou takes the person's email address from a header, set by a proxy you already run: `Remote-Email` for Authelia, `X-authentik-email` for Authentik, `X-Forwarded-Email` for oauth2-proxy. `compose.yaml` has no profile for this, so write your own service, with these variables:

```ini title="The app's environment"
SIGN_IN=header
IDENTITY_HEADER=Remote-Email
TRUSTED_PROXIES=172.30.0.2
OWNER_EMAIL=alex@example.com
FAMILY=sam@example.com
```

!!! warning "Whoever reaches Mamilou without the proxy can pass for anyone"

    Only the proxy may connect from the addresses in `TRUSTED_PROXIES`, and it must replace the header when someone sends it themselves. Don't publish Mamilou's port.

Run one app only on the volume `mamilou_data`: SQLite takes one writer. The reference says [how each variable works](https://github.com/etiennecrb/mamilou/blob/main/docs/configuration.md#signing-in).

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

Podman 4.9 and 5.7 don't work: Mamilou shows each conversation only its own folder of a volume, which they can't do.

## The apps service

The family's apps live in [Cliquet](https://github.com/etiennecrb/cliquet), a second container that only Mamilou reaches. Nobody signs in to it. It keeps each app's data and its versions, and runs each person's apps in a container of their own.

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

Every app a person owns goes with them. Copy it to the family first, with its data but without its history. Find the person's short name, then their apps:

```bash
docker compose exec -u nonroot cliquet ls /data/apps
docker compose exec -u nonroot cliquet ls /data/apps/sam
```

Then copy the one you want, here `sam/shopping` to `family/shopping`:

```bash
docker compose exec cliquet sh -c 'exec setpriv --reuid=nonroot --regid=nonroot --groups="$(id -g nonroot),$(stat -c %g /var/run/docker.sock)" -- "$@"' cliquet cliquet-server import /data/apps/sam/shopping --owner family --name shopping
```

The **Apps** page shows the copy, marked **By the family**.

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
