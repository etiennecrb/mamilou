# The image of the local sandbox: when the assistant's commands run on the app's own host rather than in a Fly Sprite,
# each conversation gets a throwaway container made from it (src/extensions/sandbox/). It holds the programs a Sprite gets, from the
# lists `scripts/sprite.sh bootstrap` reads: the Ubuntu packages of scripts/sandbox-packages.txt, and the pinned Python
# libraries of scripts/sandbox-requirements.txt in a virtual environment at /opt/mamilou/python. Built from the
# repository's root, then checked as the app runs it:
#
#   docker build -f docker/sandbox.Dockerfile -t mamilou-sandbox .
#   scripts/sandbox-check.sh
#
# For the machine's own architecture, linux/amd64 or linux/arm64 (a Raspberry Pi, Apple Silicon): the base image and
# the Python pins have both. Rebuild after a change to either list.
#
# The app makes each container: a numeric user of its own with no passwd entry, no network, a read-only root, /tmp a
# tmpfs and HOME the conversation's folder at /work/<id>, the only places it writes. The app mounts that folder, the
# skills read-only at /opt/mamilou/skills and its command daemon at /opt/mamilou/bin, and sets the command: this image
# has no user and no command of its own.

ARG UBUNTU_VERSION=26.04
# The digest that version's tag names, so a rebuild gets the same base image. Bump both together:
# `docker buildx imagetools inspect ubuntu:<version>` prints the new one.
ARG UBUNTU_DIGEST=sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd

FROM ubuntu:${UBUNTU_VERSION}@${UBUNTU_DIGEST}

COPY scripts/sandbox-packages.txt scripts/sandbox-requirements.txt /tmp/lists/

# The everyday tools a Sprite's own base image already has, so not in the shared list: they stand in for it here, where
# the base is Docker's bare Ubuntu. Only those that work offline: no curl, wget or ssh, since a conversation has no
# network. No editor either: the model edits files with its own tool, and has no terminal to run one in.
ARG BASE_TOOLS="file unzip zip xz-utils sqlite3 less bc git procps psmisc"

# The same install as bootstrap's: the packages without their recommends, then the venv by Ubuntu's own Python, which
# sees the Ubuntu libraries too, and every pin by its hash, from wheels only. The font cache is built here, since the
# root is read-only when a conversation runs, LibreOffice's own fonts included. LibreOffice looks for its profile in the
# home of the user's passwd entry, which the container's user lacks, and refuses to start: it looks in HOME instead,
# the same folder on a Sprite. The mount points are empty, owned by root.
RUN apt-get update -q \
	&& sed -e '/^#/d' -e '/^$/d' /tmp/lists/sandbox-packages.txt \
		| DEBIAN_FRONTEND=noninteractive xargs apt-get install -y -q --no-install-recommends ${BASE_TOOLS} \
	&& rm -rf /var/lib/apt/lists/* \
	&& fc-cache -s \
	&& fc-cache -s /usr/lib/libreoffice/share/fonts/truetype /usr/lib/libreoffice/program/resource/common/fonts \
	&& sed -i 's|^UserInstallation=.*|UserInstallation=file://$HOME/.config/libreoffice/4|' \
		/usr/lib/libreoffice/program/bootstraprc \
	&& /usr/bin/python3 -m venv --system-site-packages /opt/mamilou/python \
	&& /opt/mamilou/python/bin/python3 -m pip install -q --no-cache-dir --retries 5 --require-hashes \
		--only-binary :all: --root-user-action=ignore --disable-pip-version-check -r /tmp/lists/sandbox-requirements.txt \
	&& rm -rf /tmp/lists \
	&& install -d -m 0755 /work /opt/mamilou/skills /opt/mamilou/bin

ENV PATH=/opt/mamilou/python/bin:/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8
