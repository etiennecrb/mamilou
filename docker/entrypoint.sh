#!/usr/bin/env bash
# Runs the app and its Cloudflare Tunnel connector in one container, because the Fly Machine has no public IP.
# The connector is the only way in, so a missing token is a startup failure rather than an open port.
set -Eeuo pipefail

if [[ -z "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]]; then
	echo "CLOUDFLARE_TUNNEL_TOKEN is not set: the app would have no ingress." >&2
	exit 1
fi

# The tunnel is the only way in, and the connector reaches the app over loopback, where Fly's private network reaches
# it too: a proxy's identity header could not come from an address that only the proxy uses, so whoever reaches the
# tunnel or another Machine could name anyone. This image signs people in with Cloudflare Access alone.
if [[ "${SIGN_IN:-}" == header ]]; then
	echo "SIGN_IN=header is refused in this image: the tunnel's connector reaches the app over loopback, so anyone" \
		"reaching the tunnel could name anyone. Use SIGN_IN=access with the tunnel." >&2
	exit 1
fi

children=()
stop() {
	local pid
	((${#children[@]} > 0)) || return 0
	kill -TERM "${children[@]}" 2>/dev/null || true
	# The app closes the Harness and its SQLite handle on SIGTERM; give it the window Fly's kill_timeout allows.
	for pid in "${children[@]}"; do
		wait "${pid}" 2>/dev/null || true
	done
}
# A stop that Fly asked for (a deploy, `fly machine stop`) is not a crash: exit 0, so the on-failure restart policy
# does not bring the Machine back. Set before any work: as PID 1 this script ignores a signal it has no handler for,
# so a stop during startup would otherwise be lost and the Machine killed only when kill_timeout runs out.
trap 'stop; exit 0' TERM INT

# Only this script runs as root, and only to hand the volume over: Fly mounts it root-owned, and a restore
# through `fly console` writes root-owned files onto it. The app runs as the image's unprivileged `node` user, and the
# connector as `cloudflared`, a user of its own: a process can read the environment of another of its user's
# (/proc/<pid>/environ), so the app's could otherwise read the tunnel token. setpriv execs in place, so the PIDs
# below are the processes themselves.
data_dir=${DATA_DIR:-/data}
mkdir -p -- "${data_dir}"
chown -R node:node -- "${data_dir}"
export HOME=/home/node
as_node=(setpriv --reuid=node --regid=node --init-groups)
as_connector=(setpriv --reuid=cloudflared --regid=cloudflared --init-groups --no-new-privs)

# HOST and PORT come from the image. The app binds every interface so Fly's health check reaches it over the
# private network; cloudflared connects over loopback. Only the connector needs the tunnel token, so the app gets it
# under neither name, the secret's or the TUNNEL_TOKEN that cloudflared reads: nothing the model can steer inside the
# app can print it. `env` execs in place too.
"${as_node[@]}" env -u CLOUDFLARE_TUNNEL_TOKEN -u TUNNEL_TOKEN node dist/server/index.js &
app=$!
children+=("${app}")

# Metrics stay on loopback; the connector's own log lines show up in `fly logs`. The connector keeps only the
# variables it needs, so neither the API keys nor a secret added later ever reach it. Unsetting them in a subshell
# that then execs keeps the token off any command line, and the PID below is still the connector's. cloudflared reads
# its token from TUNNEL_TOKEN; the Fly secret has the longer name so that `fly secrets list` says what it is for.
(
	export TUNNEL_TOKEN=${CLOUDFLARE_TUNNEL_TOKEN}
	for name in $(compgen -e); do
		case "${name}" in
			PATH | TUNNEL_TOKEN) ;;
			*) unset "${name}" 2>/dev/null || true ;;
		esac
	done
	export HOME=/nonexistent
	exec "${as_connector[@]}" cloudflared tunnel --no-autoupdate --metrics 127.0.0.1:9090 run
) &
tunnel=$!
children+=("${tunnel}")

# A signal interrupts this wait and runs the trap above, which exits; reaching the next line means one of the two
# ended on its own.
status=0
wait -n "${app}" "${tunnel}" || status=$?

echo "app or tunnel exited (status ${status}); stopping the other" >&2
stop
# An unexpected exit is a failure even if the process reported 0, so the on-failure policy restarts the Machine.
exit "$((status == 0 ? 1 : status))"
