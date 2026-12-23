---
description: One script copies Mamilou's data, its apps and its settings every night. How to restore a copy, here or on another machine.
icon: lucide/archive-restore
---

# Back up and restore

Three things make a copy: the volume `mamilou_data`, the apps' volume `mamilou_cliquet`, and `.env`. The script takes them together, and stops Mamilou for about 20 seconds.

## Every night

Write `~/mamilou-backup.sh`:

```sh title="~/mamilou-backup.sh"
#!/bin/sh
# Stops Mamilou for a few seconds, copies its data, and starts it again.
set -eu
cd "$HOME/mamilou"
backups="$HOME/mamilou-backups"
now=$(date +%F-%H%M)
mkdir -p -m 700 "$backups"

trap 'docker compose start' EXIT
docker compose stop
docker run --rm -v mamilou_data:/data -v mamilou_cliquet:/cliquet -v "$backups:/backups" \
  mamilou tar czf "/backups/mamilou-$now.tar.gz" /data /cliquet
cp .env "$backups/env-$now"

# Copies older than 30 days go.
find "$backups" -type f -mtime +30 -delete
echo "Copied: $backups/mamilou-$now.tar.gz"
```

Run it once, then every night at 3:30, by the machine's clock:

```bash
sh ~/mamilou-backup.sh
(crontab -l 2>/dev/null | grep -v mamilou-backup.sh; echo '30 3 * * * sh $HOME/mamilou-backup.sh > $HOME/mamilou-backup.log 2>&1') | crontab -
```

The next day, look for the new copy in `~/mamilou-backups`. If it isn't there, `~/mamilou-backup.log` says why. Without that file either, the machine has no cron.

!!! warning "Keep a copy on another machine, and keep it private"

    It holds everyone's conversations and all your keys. Without the `CONNECTOR_KEY` of its `.env`, the keys typed in the app can't be read again.

## Restore

What was written since the copy is lost. The first check stops everything if the copy is missing or damaged.

```bash
copy=2026-12-22-1015
cd ~/mamilou &&
tar tzf ~/mamilou-backups/mamilou-$copy.tar.gz > /dev/null &&
docker compose down &&
docker volume rm -f mamilou-work &&
docker volume rm -f mamilou_data mamilou_cliquet &&
docker compose up --no-start &&
docker run --rm -v mamilou_data:/data -v mamilou_cliquet:/cliquet -v ~/mamilou-backups:/backups \
  mamilou tar xzf /backups/mamilou-$copy.tar.gz -C / &&
docker compose up -d
```

## Move to another machine

1. Back up, then run `docker compose down` on the old one. From then on, start only the new one: the database takes one writer.
2. With Tailscale, remove the old `mamilou` on the [Machines page](https://login.tailscale.com/admin/machines), so that the new one gets the same name, and make a new auth key. With Cloudflare Access, the tunnel follows its token.
3. Copy `~/mamilou-backups` to the new machine, then:

    ```bash
    copy=2026-12-22-1015
    git clone https://github.com/etiennecrb/mamilou.git ~/mamilou
    cd ~/mamilou
    cp ~/mamilou-backups/env-$copy .env
    ```

4. With Tailscale, put the new key in `TS_AUTHKEY`. Then:

    ```bash
    docker compose up --no-start --build &&
    docker run --rm -v mamilou_data:/data -v mamilou_cliquet:/cliquet -v ~/mamilou-backups:/backups \
      mamilou tar xzf /backups/mamilou-$copy.tar.gz -C / &&
    docker compose up -d
    ```

5. Set the nightly backup up again. With Tailscale, disable the new machine's key expiry.

The files Mamilou was still working on aren't in a copy. What it gave you is.
