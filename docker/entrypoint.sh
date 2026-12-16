#!/usr/bin/env bash
# Runs the app, and its Cloudflare Tunnel connector when CLOUDFLARE_TUNNEL_TOKEN is set, in one container: on Fly the
# Machine has no public IP, so the tunnel is the way in. Without the token the app runs alone, for a proxy in front of
# it that is not this image's, such as a Tailscale container sharing its network.
set -Eeuo pipefail

# A variable as the app reads it, trimmed (src/config.ts).
trimmed() {
	local value=$1
	value=${value#"${value%%[![:space:]]*}"}
	printf '%s' "${value%"${value##*[![:space:]]}"}"
}

# Each check below names the SIGN_IN modes it allows, so a value the two read differently is refused here rather than
# let through.
sign_in=$(trimmed "${SIGN_IN:-}")

if [[ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]]; then
	# Anyone may reach the tunnel, and its connector reaches the app over loopback, where Fly's private network
	# reaches it too. The local mode would make them all the owner, and a proxy's identity header could not come from
	# an address only the proxy uses, so they could name anyone. Behind the tunnel, only Access's signed token counts.
	if [[ "${sign_in}" != access ]]; then
		echo "SIGN_IN must be access with CLOUDFLARE_TUNNEL_TOKEN, got \"${sign_in}\". Anyone may reach the tunnel," \
			"and its connector reaches the app over loopback: unset, every request would be the owner's, and with" \
			"header anyone could name anyone." >&2
		exit 1
	fi
else
	# Without the tunnel the app's port is the way in. Unset, SIGN_IN is the local mode, where every request is the
	# owner's: whoever reached the port would be the owner, so this image needs a way of signing in.
	case "${sign_in}" in
		header) ;;
		access)
			# On Fly, a deployment that lost its tunnel secret starts with no way in: this line in its logs says why.
			echo "No CLOUDFLARE_TUNNEL_TOKEN is set, so no tunnel runs: the app is reachable only on its own network." >&2
			;;
		*)
			echo "SIGN_IN must be header or access without CLOUDFLARE_TUNNEL_TOKEN, got \"${sign_in}\". Unset, every" \
				"request is the owner's, so whoever reached the port would be the owner. Set SIGN_IN=header behind a" \
				"proxy that signs people in, SIGN_IN=access behind Cloudflare Access, or CLOUDFLARE_TUNNEL_TOKEN to run" \
				"the tunnel." >&2
			exit 1
			;;
	esac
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
# The app keeps node's own groups, and joins the group of the local sandbox's Docker socket when DOCKER_SOCKET names
# one: compose's group_add and `docker run --group-add` give that group to the container's first process, and
# setpriv's --init-groups would drop it again, rebuilding the groups from /etc/group, which does not know the host's
# docker group. Reading the socket's group here also takes no setting from the owner. With rootless Docker, or Docker
# Desktop, the socket shows as group 0: being in it lets node write only to a few man page folders of this image,
# far less than the socket itself, which already controls the machine's Docker.
node_groups=$(id -G node)
docker_socket=$(trimmed "${DOCKER_SOCKET:-}")
if [[ -S "${docker_socket}" ]]; then
	node_groups+=" $(stat -c %g -- "${docker_socket}")"
fi
as_node=(setpriv --reuid=node --regid=node "--groups=${node_groups// /,}")
as_connector=(setpriv --reuid=cloudflared --regid=cloudflared --init-groups --no-new-privs)

# HOST and PORT come from the image. The app binds every interface so Fly's health check reaches it over the
# private network; cloudflared, or a proxy sharing the container's network, connects over loopback. Only the connector
# needs the tunnel token, so the app gets it under neither name, the secret's or the TUNNEL_TOKEN that cloudflared
# reads: nothing the model can steer inside the app can print it. `env` execs in place too.
"${as_node[@]}" env -u CLOUDFLARE_TUNNEL_TOKEN -u TUNNEL_TOKEN node dist/server/index.js &
children+=("$!")
running=app

# Metrics stay on loopback; the connector's own log lines show up in `fly logs`. The connector keeps only the
# variables it needs, so neither the API keys nor a secret added later ever reach it. Unsetting them in a subshell
# that then execs keeps the token off any command line, and the PID below is still the connector's. cloudflared reads
# its token from TUNNEL_TOKEN; the Fly secret has the longer name so that `fly secrets list` says what it is for.
if [[ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]]; then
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
	children+=("$!")
	running+=" or tunnel"
fi

# A signal interrupts this wait and runs the trap above, which exits; reaching the next line means one of the
# children ended on its own.
status=0
wait -n "${children[@]}" || status=$?

echo "${running} exited (status ${status}); stopping" >&2
stop
# An unexpected exit is a failure even if the process reported 0, so the on-failure policy restarts the Machine.
exit "$((status == 0 ? 1 : status))"
