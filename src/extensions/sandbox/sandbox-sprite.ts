// The sandbox in one Fly Sprite for the whole app, and in it a Unix user and a directory per conversation.
//
// `bash`, `read`, `write` and `edit` reach the Sprite through pi-env, the remote-environment daemon
// `@flydotio/pi-durable-sprites` runs there over a Sprites exec WebSocket. Each conversation gets its own daemon,
// started as its own user by the root-owned launcher below, so the kernel keeps one chat out of another's files.
//
// What one shared Sprite gives up, on purpose: a Sprite per conversation would keep a disk for every chat ever, since
// nothing says a conversation is closed. The kernel is shared, so a kernel exploit in one conversation reaches the
// others' directories, though never the keys or the database. CPU, memory and disk are shared, with only a process
// limit per conversation. Checkpoints, services and the Sprite's URL act on every conversation at once, which is why
// the model gets none of them (no `createSpritesExtension()`).

import type { Context } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { FileError, Result } from "@earendil-works/pi-durable/env";
import { APIError, ExecError, type Sprite, type SpriteCommand, SpritesClient } from "@fly/sprites";
import { type DaemonProcess, deployDaemon, SpritesExecutionEnv } from "@flydotio/pi-durable-sprites";
import {
	conversationDir,
	conversationSandbox,
	flushDir,
	NO_OWNER,
	OTHER_OWNER,
	ownerCheck,
	PYTHON_DIR,
	SANDBOX_SKILLS_DIR,
	type Sandbox,
	SandboxLost,
	type SandboxOptions,
	skillsArchive,
} from "./sandbox.ts";

/** The launcher's path in the Sprite: root-owned, run through `sudo` by the Sprite's `sprite` user. */
const ENTER = "/opt/mamilou/bin/enter";

/** What the setup writes to stderr when the Sprite has no Python environment: it was never bootstrapped. */
const NO_PYTHON = "mamilou: no Python environment";
/**
 * The image's own folders every user may write in, beyond those the launcher gives each conversation: listed by the
 * setup, NUL-separated, and covered by the launcher (`ENTER_SCRIPT`).
 */
const SHARED_FOLDERS = "/opt/mamilou/shared";

/** A conversation's environment in the Sprite, which flushes a directory as a command (`flushDir`). */
class SandboxEnv extends SpritesExecutionEnv {
	flushDir(path: string, context: Context): Promise<Result<void, FileError>> {
		return flushDir(this, path, context);
	}
}

/** How long the setup may take, and the upload of the skills, which can be several MB. */
const SETUP_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 180_000;

/** Egress denied for every host. `{ rules: [] }` would mean no enforcement at all, not deny-all. */
const DENY_ALL = { rules: [{ domain: "*", action: "deny" as const }] };

/**
 * `enter <id> <program> [args...]`: run `program` as conversation `id`'s user, in its directory and its own
 * namespaces. The user and the directory are created on the first start, so a deleted directory comes back empty.
 * Namespaces are part of the boundary, not hardening: `/.sprite/api.sock` is world-writable and manages the whole
 * Sprite's checkpoints and services, so a conversation must not see `/.sprite`. Any step that fails stops the start.
 */
export const ENTER_SCRIPT = `#!/bin/bash
# Written by Mamilou (src/extensions/sandbox/sandbox-sprite.ts) at every start; edit it there.
set -euo pipefail
id=$1
program=$2
shift 2
case $id in '' | *[!0-9]*)
	echo "enter: conversation id must be digits: $id" >&2
	exit 64
	;;
esac
user=c$id
uid=$((100000 + id))
home=/work/$id
# Its private /tmp lives beside the home, not in it: root creates, chowns and mounts it below, and a path inside a
# directory the user owns could be swapped for a symlink to anything root then hands the user.
tmp=/work/.tmp/$id

# The user and its group share the number, so setpriv's --regid and the files' group agree. The -K keys widen the
# login.defs ranges, which would otherwise warn about every conversation.
getent group "$user" >/dev/null || groupadd -K GID_MAX=2000000000 --gid "$uid" "$user"
getent passwd "$user" >/dev/null || useradd -K UID_MAX=2000000000 --uid "$uid" --gid "$uid" --home-dir "$home" --no-create-home --shell /bin/bash "$user"
install -d -o root -g root -m 0711 /work /work/.tmp
install -d -o "$user" -g "$user" -m 0700 "$home" "$tmp"

# The daemon is uploaded under /home/sprite, which a conversation user cannot read: run a root-owned copy.
case $program in /home/sprite/*)
	copy=/opt/mamilou/bin/$(basename "$program")
	[ -x "$copy" ] || install -o root -g root -m 0755 "$program" "$copy"
	program=$copy
	;;
esac

# As root in the new namespaces: a network with only loopback, an empty /.sprite, and nowhere to write that another
# conversation reads. /tmp and /var/tmp are its own folder; /dev/shm and /run/lock its own memory, gone with its last
# process; any other folder every user may write in (the setup lists them) is covered, empty and read-only, whatever
# is in it. Then the user, with no way back to privileges, a process limit (counted per user, so per conversation) and
# a fixed environment.
inner='
	set -euo pipefail
	user=$1 uid=$2 home=$3 tmp=$4
	shift 4
	ip link set lo up || echo "enter: no loopback" >&2
	mount --bind "$tmp" /tmp
	if [ -d /var/tmp ]; then mount --bind "$tmp" /var/tmp; fi
	if [ -d /dev/shm ]; then mount -t tmpfs -o nosuid,nodev,mode=1777,size=64m mamilou-shm /dev/shm; fi
	if [ -d /run/lock ]; then mount -t tmpfs -o nosuid,nodev,noexec,mode=1777,size=1m mamilou-lock /run/lock; fi
	mount -t tmpfs -o ro,mode=0555,size=4k mamilou-mask /.sprite
	if [ -r ${SHARED_FOLDERS} ]; then
		while IFS= read -r -d "" shared; do
			if [ -d "$shared" ]; then mount -t tmpfs -o ro,mode=0555,size=4k mamilou-mask "$shared"; fi
		done < ${SHARED_FOLDERS}
	fi
	ulimit -u 1024
	cd "$home"
	exec setpriv --reuid="$uid" --regid="$uid" --init-groups --no-new-privs --bounding-set=-all --inh-caps=-all env -i HOME="$home" USER="$user" LOGNAME="$user" SHELL=/bin/bash PATH=${PYTHON_DIR}/bin:/usr/local/bin:/usr/bin:/bin TMPDIR=/tmp LANG=C.UTF-8 "$@"
'
exec unshare --net --mount --pid --fork --mount-proc /bin/bash -c "$inner" enter "$user" "$uid" "$home" "$tmp" "$program" "$@"
`;

/**
 * What removes conversation `$id` from the Sprite: its processes, its files, then its user and its folders, in that
 * order, so that one cut short leaves its user, its group or a folder to say so. With none of these there is nothing to
 * remove, and the walk of the disk is skipped: the launcher makes the user before anything runs as it, and only this
 * removes it, after its files. One at a time for each conversation: a run the app gave up on may go on in the Sprite, and
 * must be over before the daemon that follows the next one starts. The locks are in a folder only root opens, since
 * whoever can read a file can keep it locked.
 */
const ERASE = `	exec 9> "/opt/mamilou/emptying/$id"
	flock 9
	if getent passwd "c$id" >/dev/null || getent group "c$id" >/dev/null || [ -e "/work/$id" ] || [ -e "/work/.tmp/$id" ]; then
		pkill -KILL -u "c$id" || true
		# What it left anywhere else on the disk, a world-writable folder the launcher does not make private: its ID, and
		# so its uid, can come back, and the conversation that gets it must not find these.
		find / -xdev -uid "$((100000 + id))" -delete 2>/dev/null || true
		# A folder of its that holds another's file cannot go: it becomes root's.
		find / -xdev -uid "$((100000 + id))" -exec chown root:root {} + 2>/dev/null || true
		if getent passwd "c$id" >/dev/null; then userdel -f "c$id"; fi
		if getent group "c$id" >/dev/null; then groupdel "c$id"; fi
		rm -rf -- "/work/$id" "/work/.tmp/$id"
	fi`;

/**
 * Run as root once per process: the directories, the launcher, the owner marker, and the removal of erased
 * conversations. `$1` is the launcher in base64, `$2` this database's owner ID, and the rest the IDs of conversations
 * the thread purge erased, whose user and directory go, and whose processes are killed. It prints the version of the
 * skills in place, so they are sent only when they changed (`SKILLS_SCRIPT`). Before the owner check it only makes sure
 * the folders exist and `/home/sprite` is private: a Sprite that belongs to another database is otherwise left as it
 * is.
 */
export const SETUP_SCRIPT = `set -euo pipefail
install -d -o root -g root -m 0755 /opt/mamilou /opt/mamilou/bin
install -d -o root -g root -m 0700 /opt/mamilou/emptying
install -d -o root -g root -m 0711 /work
chmod 0700 /home/sprite
if [ -e /opt/mamilou/owner ] && [ "$(cat /opt/mamilou/owner)" != "$2" ]; then
	echo "this Sprite belongs to another Mamilou database" >&2
	exit ${OTHER_OWNER}
fi
printf %s "$2" > /opt/mamilou/owner
printf %s "$1" | base64 -d > /opt/mamilou/bin/enter.new
chmod 0755 /opt/mamilou/bin/enter.new
mv -f /opt/mamilou/bin/enter.new /opt/mamilou/bin/enter
shift 2
for id in "$@"; do
	case $id in '' | *[!0-9]*) continue ;; esac
${ERASE}
done
# A folder every user may write in is one two conversations would share. The launcher gives each its own /tmp, /var/tmp,
# /dev/shm and /run/lock, and covers the others the image has (Ubuntu 26.04's /var/lib/pebble/default), listed here: the
# topmost of each, outside the conversations' /work and the app's own folders, so that no folder on the way to one is
# a conversation user's to rename. The disk is left as it is.
find / -xdev -path /tmp -prune -o -path /var/tmp -prune -o -path /run/lock -prune -o -path /work -prune -o -path /opt/mamilou -prune -o -path /home/sprite -prune -o -type d -perm -0002 -print0 -prune > ${SHARED_FOLDERS}.new 2>/dev/null || true
mv -f ${SHARED_FOLDERS}.new ${SHARED_FOLDERS}
[ -x ${PYTHON_DIR}/bin/python3 ] || echo "${NO_PYTHON}" >&2
cat ${SANDBOX_SKILLS_DIR}/.version 2>/dev/null || true
`;

const OWNER_CHECK = ownerCheck("Sprite", "/opt/mamilou/owner");

/**
 * Run as root before a new conversation's first daemon: whatever is in the Sprite under its ID, `$2`, is another's, and
 * goes as an erased conversation's does (`UnusedFolder` in `sandbox.ts`). Nearly always there is nothing.
 */
export const EMPTY_SCRIPT = `${OWNER_CHECK}
id=$2
case $id in '' | *[!0-9]*)
	echo "not a conversation id: $id" >&2
	exit 64
	;;
esac
${ERASE}
`;

/**
 * Run as root after the setup, only when the skills in place are not this version: stdin is the skills as a tar
 * archive, unpacked beside the installed ones and swapped in. `$1` is this database's owner ID, checked again, and `$2`
 * the version, written beside them.
 */
export const SKILLS_SCRIPT = `${OWNER_CHECK}
skills=${SANDBOX_SKILLS_DIR}
rm -rf "$skills.new" "$skills.old"
install -d -o root -g root -m 0755 "$skills.new"
tar -x -m --no-same-owner -C "$skills.new"
printf %s "$2" > "$skills.new/.version"
if [ -e "$skills" ]; then mv "$skills" "$skills.old"; fi
mv "$skills.new" "$skills"
rm -rf "$skills.old"
`;

/** The command that starts conversation `id`'s daemon: `sudo` runs the launcher, which runs the daemon as its user. */
export function launchCommand(id: ConversationId, daemon: string, token: string): [string, string[]] {
	return ["sudo", ["-n", ENTER, String(id), daemon, "serve", "--token", token]];
}

export type SpriteSandboxOptions = SandboxOptions & {
	token: string;
	name: string;
	/** The Sprites API; tests pass a fake. */
	client?: Pick<SpritesClient, "sprite" | "getSprite" | "createSprite">;
	/** Uploads the daemon and returns its path in the Sprite; tests pass a fake. */
	deploy?: (sprite: Sprite) => Promise<string>;
};

export function openSpriteSandbox(options: SpriteSandboxOptions): Sandbox {
	const client = options.client ?? new SpritesClient(options.token);
	const deploy = options.deploy ?? deployDaemon;
	// A handle: naming a Sprite calls nothing, and the setup makes sure it exists before the first daemon starts.
	const sprite = client.sprite(options.name);
	const skills = skillsArchive(options.skills ?? []);
	return conversationSandbox(options, {
		where: `Sprite ${sprite.name}`,
		prepare: (forget) => prepare(client, sprite, options.owner, forget, skills),
		empty: (id) => empty(sprite, options.owner, id),
		open: (id, token) => openDaemonAs(sprite, deploy, id, token),
		env: (id, connection) => new SandboxEnv({ sprite, connection, cwd: conversationDir(id) }),
	});
}

/**
 * Create the Sprite if it is missing, deny its egress, install the launcher, and send the skills if the Sprite does not
 * have this version of them. Never inside a commit: these are network calls. The privileges policy stays unset: every
 * profile drops the capabilities the launcher needs, and `noNewPrivileges` stops `sudo`; each conversation gets the
 * per-process version from `setpriv` instead.
 */
async function prepare(
	client: NonNullable<SpriteSandboxOptions["client"]>,
	sprite: Sprite,
	owner: string,
	forget: readonly ConversationId[],
	skills: { archive: Buffer; version: string },
): Promise<void> {
	const name = sprite.name;
	await ensureExists(client, name);
	await sprite.updateNetworkPolicy(DENY_ALL);
	const launcher = Buffer.from(ENTER_SCRIPT).toString("base64");
	const setup = await runAsRoot(sprite, "setup", "setting up", SETUP_SCRIPT, [launcher, owner, ...forget.map(String)]);
	if (setup.stderr.includes(NO_PYTHON)) {
		console.warn(
			`sandbox: Sprite ${name} has no ${PYTHON_DIR}, so the skills' Python libraries are missing: run scripts/sprite.sh bootstrap ${name}`,
		);
	}
	if (setup.stdout.trim() === skills.version) {
		return;
	}
	const args = [owner, skills.version];
	await runAsRoot(sprite, "skills", "installing the skills in", SKILLS_SCRIPT, args, skills.archive);
}

/** Remove what the Sprite holds under the ID of conversation `id`, which never ran anything there. */
async function empty(sprite: Sprite, owner: string, id: ConversationId): Promise<void> {
	await runAsRoot(sprite, "empty", "emptying a folder in", EMPTY_SCRIPT, [owner, String(id)]);
}

/** Run one of the scripts above as root, `step` its `$0`; `doing` names it in the error a failure throws. */
async function runAsRoot(
	sprite: Sprite,
	step: string,
	doing: string,
	script: string,
	args: string[],
	input?: Buffer,
): Promise<{ stdout: string; stderr: string }> {
	const result = await run(sprite, "sudo", ["-n", "bash", "-c", script, step, ...args], input);
	if (result.exitCode === OTHER_OWNER) {
		throw new Error(`Sprite ${sprite.name} belongs to another Mamilou database: give this one its own SPRITE_NAME`);
	}
	// Destroyed and made again while the app ran: nothing runs there before the setup closes its network again.
	if (result.exitCode === NO_OWNER) {
		throw new SandboxLost(`Sprite ${sprite.name} no longer has what the setup made`);
	}
	if (result.exitCode !== 0) {
		throw new Error(`${doing} Sprite ${sprite.name} failed (exit ${result.exitCode}): ${result.stderr.trim()}`);
	}
	return result;
}

async function ensureExists(client: NonNullable<SpriteSandboxOptions["client"]>, name: string): Promise<void> {
	try {
		await client.getSprite(name);
	} catch (error) {
		if (!(error instanceof APIError && error.statusCode === 404)) {
			throw error;
		}
		await client.createSprite(name);
	}
}

/**
 * Run a program in the Sprite as its default user; a nonzero exit is returned, not thrown. With `input`, it goes on the
 * program's stdin, over HTTP: the exec call that takes stdin whole. Either way its output is a few lines at most.
 */
async function run(
	sprite: Sprite,
	file: string,
	args: string[],
	input?: Buffer,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	try {
		const result =
			input === undefined
				? await sprite.execFile(file, args, { timeout: SETUP_TIMEOUT_MS })
				: await sprite.execFileHTTP(file, args, { timeout: UPLOAD_TIMEOUT_MS, input });
		return { exitCode: 0, stdout: String(result.stdout), stderr: String(result.stderr) };
	} catch (error) {
		if (error instanceof ExecError) {
			return { exitCode: error.exitCode, stdout: String(error.stdout), stderr: String(error.stderr) };
		}
		throw error;
	}
}

/** What `SpriteCommand`, a Node `EventEmitter`, takes as a listener. */
type Listener = Parameters<SpriteCommand["on"]>[1];

/**
 * `openDaemon()` from `@flydotio/pi-durable-sprites` (`dist/transport.js`), with the launcher in front of the daemon.
 * Keep the two in step when the package is bumped: the end of stdin stops the daemon, and the WebSocket is closed only
 * if it does not exit within two seconds, so the end-of-file frame is not lost.
 */
async function openDaemonAs(
	sprite: Sprite,
	deploy: (sprite: Sprite) => Promise<string>,
	id: ConversationId,
	token: string,
): Promise<DaemonProcess> {
	const [file, args] = launchCommand(id, await deploy(sprite), token);
	const command = sprite.spawn(file, args);
	await new Promise<void>((resolve, reject) => {
		command.once("spawn", () => resolve());
		command.once("error", reject);
	});
	return {
		stdin: command.stdin,
		stdout: command.stdout,
		stderr: command.stderr,
		on: (event: string, listener: Listener) => command.on(event, listener),
		once: (event: string, listener: Listener) => command.once(event, listener),
		kill: () => {
			command.stdin.end();
			const timer = setTimeout(() => command.close(), 2000);
			timer.unref();
			command.once("exit", () => clearTimeout(timer));
		},
	};
}
