# The image a deployment runs: on Fly.io, one Machine behind a Cloudflare Tunnel; elsewhere, the app alone behind a
# proxy that signs people in. The app itself is unchanged: one Node process, one SQLite file, no build-time
# configuration. Never bake a secret into this file; the model provider's key, EXA_API_KEY, GOOGLE_MAPS_API_KEY,
# GOOGLE_MAPS_EMBED_KEY, GOOGLE_CALENDAR_KEY, SPRITES_TOKEN and CLOUDFLARE_TUNNEL_TOKEN are Fly secrets, and MODELS and
# the other settings are in fly.toml's [env].

ARG NODE_VERSION=24.21.0
# The digest that version's bookworm-slim tag names, so a rebuild gets the same base image. Bump both together:
# `docker buildx imagetools inspect node:<version>-bookworm-slim` prints the new one.
ARG NODE_DIGEST=sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20

FROM node:${NODE_VERSION}-bookworm-slim@${NODE_DIGEST} AS build
WORKDIR /app

# --ignore-scripts skips the git hooks in `prepare`; nothing else in the tree needs an install script.
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY tsconfig.json tsconfig.build.json ./
COPY scripts ./scripts
COPY styles ./styles
COPY src ./src
COPY public ./public
# Writes dist/, public/app.css and public/vendor/. Generated files are not in the build context.
RUN npm run build

FROM node:${NODE_VERSION}-bookworm-slim@${NODE_DIGEST} AS runtime

# sqlite3 is for consistent backups of the database; the app does not call it. No sandbox backend is
# installed: the assistant's commands run off-box, in a Fly Sprite or in a container on the host's Docker
# (sandbox-sprite.ts and sandbox-docker.ts in src/extensions/sandbox/), which the app reaches through Docker's socket
# with no docker CLI, not in an in-guest bubblewrap. cloudflared is pinned by version and checked by digest: bump both together.
ARG CLOUDFLARED_VERSION=2026.10.2
ARG TARGETARCH
RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates curl sqlite3 \
	&& case "${TARGETARCH:-amd64}" in \
		amd64) cloudflared_sha256=35fbdd2beb378436c7da377d7358cea8e33f9c94a6705d1d8036bf9b0d6d8005 ;; \
		arm64) cloudflared_sha256=b7e55b4d9702c2ab5f8348f780bb1db044527fc555367714c78e0595750a4665 ;; \
		*) echo "unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
	esac \
	&& curl -fsSLo /usr/local/bin/cloudflared \
		"https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/cloudflared-linux-${TARGETARCH:-amd64}" \
	&& echo "${cloudflared_sha256}  /usr/local/bin/cloudflared" | sha256sum -c - \
	&& chmod 0755 /usr/local/bin/cloudflared \
	&& apt-get purge -y --auto-remove curl \
	&& rm -rf /var/lib/apt/lists/* \
	&& useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin cloudflared

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY --from=build /app/public ./public
# The skills are read from here at startup (src/extensions/skills/skills.ts), as they are in the repository.
COPY skills ./skills
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/entrypoint.sh

# The Fly Machine has no public IP: ingress is the Cloudflare Tunnel that the entrypoint starts when it has a token.
# Without one, ingress is a proxy in front, and the app's port must be reachable only by it. Fly's health check reaches
# the app over the private network, which requires binding every interface, not loopback.
ENV HOST=0.0.0.0 PORT=8080 DATA_DIR=/data
VOLUME ["/data"]

# CMD, not ENTRYPOINT: `fly console` replaces the container command with `sleep inf` so that the app does not
# start during a restore. With ENTRYPOINT the restore machine would run the app against the volume.
# No `USER`: the entrypoint starts as root to give the root-owned volume to `node`, then runs the app as `node` and
# any tunnel connector as `cloudflared`, a user of its own, so the app's processes cannot read the connector's token.
CMD ["/usr/local/bin/entrypoint.sh"]
