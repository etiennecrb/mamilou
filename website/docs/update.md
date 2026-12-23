---
description: Take the latest Mamilou in a few commands, see what changed first, and go back if the new version doesn't suit you.
icon: lucide/refresh-cw
---

# Update

There are no numbered versions yet: an update takes the latest state of `main`. Look at it first, and note your version:

```bash
cd ~/mamilou
git fetch
git --no-pager log --oneline HEAD..origin/main   # what changed
git rev-parse --short HEAD                       # your version, to go back to
```

Then take it. This starts with [the backup](backup.md#every-night), and stops at the first step that fails:

```bash
cd ~/mamilou &&
sh ~/mamilou-backup.sh &&
git pull &&
docker compose up -d --build &&
docker ps -aq --filter label=cliquet.sandbox=1 --filter name=mamilou-cliquet- | xargs -r docker rm -f &&
docker image prune -f
```

Don't skip the backup: a new version may change how the data is kept, and only the copy undoes that. The `docker rm` line removes the containers that run the family's apps, which come back in their new version with their data.

## Go back

With the version and the copy you noted:

```bash
version=3f2a9c1
copy=2026-12-22-1015
cd ~/mamilou &&
tar tzf ~/mamilou-backups/mamilou-$copy.tar.gz > /dev/null &&
git checkout $version &&
docker compose build &&
docker compose down &&
docker ps -aq --filter label=cliquet.sandbox=1 --filter name=mamilou-cliquet- | xargs -r docker rm -f &&
docker volume rm -f mamilou-work &&
docker volume rm -f mamilou_data mamilou_cliquet &&
docker compose up --no-start &&
docker run --rm -v mamilou_data:/data -v mamilou_cliquet:/cliquet -v ~/mamilou-backups:/backups \
  mamilou tar xzf /backups/mamilou-$copy.tar.gz -C / &&
docker compose up -d
```

To update again later, start with `git checkout main`.
