// The assistant's computer: one Fly Sprite for the whole app, and in it a Unix user and a directory per conversation.
//
// Model-driven commands never run in this process, which holds the API keys and the database. `bash`, `read`, `write`
// and `edit` reach the Sprite through pi-env, the remote-environment daemon `@flydotio/pi-durable-sprites` runs there
// over a Sprites exec WebSocket. Each conversation gets its own daemon, started as its own user by the root-owned
// launcher below, so the kernel keeps one chat out of another's files.
//
// What one shared Sprite gives up, on purpose: a Sprite per conversation would keep a disk for every chat ever, since
// nothing says a conversation is closed. The kernel is shared, so a kernel exploit in one conversation reaches the
// others' directories, though never the keys or the database. CPU, memory and disk are shared, with only a process
// limit per conversation. Checkpoints, services and the Sprite's URL act on every conversation at once, which is why
// the model gets none of them (no `createSpritesExtension()`).

import { createHash, randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import { type ConversationId, defineDoc, type EnvTarget, type Harness } from "@earendil-works/pi-durable";
import { type ExecutionEnv, err, FileError, ok, type Result } from "@earendil-works/pi-durable/env";
import { APIError, ExecError, type Sprite, type SpriteCommand, SpritesClient } from "@fly/sprites";
import { DaemonConnection, type DaemonProcess, deployDaemon, SpritesExecutionEnv } from "@flydotio/pi-durable-sprites";

/** The launcher's path in the Sprite: root-owned, run through `sudo` by the Sprite's `sprite` user. */
const ENTER = "/opt/mamilou/bin/enter";

/** Where the setup puts the skills (`skills.ts`): root-owned, readable by every conversation. */
export const SANDBOX_SKILLS_DIR = "/opt/mamilou/skills";

/**
 * The Python environment `scripts/sprite.sh bootstrap` makes for the libraries Ubuntu does not package. It sees the Ubuntu
 * ones too, and comes first in every conversation's PATH, so `python3` is its own.
 */
const PYTHON_DIR = "/opt/mamilou/python";
/** What the setup writes to stderr when the Sprite has no such environment: it was never bootstrapped. */
const NO_PYTHON = "mamilou: no Python environment";
/**
 * The image's own folders every user may write in, beyond those the launcher gives each conversation: listed by the
 * setup, NUL-separated, and covered by the launcher (`ENTER_SCRIPT`).
 */
const SHARED_FOLDERS = "/opt/mamilou/shared";

/**
 * Opens the directory at argv[1] read-only, as a directory, and fsyncs it, as Pi Durable's Node environment does; on
 * failure, prints the error's name (ENOTDIR, ENOENT, ...) to stderr and exits 1.
 */
const FLUSH_DIR_SCRIPT = `
import errno, os, sys
try:
    fd = os.open(sys.argv[1], os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
except OSError as error:
    print(errno.errorcode.get(error.errno, "EIO"), file=sys.stderr)
    sys.exit(1)
`;

/** What `flushDir` fails with for the error `FLUSH_DIR_SCRIPT` names. */
const FLUSH_DIR_ERRORS: Record<string, FileError["code"]> = {
	ENOTDIR: "not_directory",
	ENOENT: "not_found",
	EACCES: "permission_denied",
	EPERM: "permission_denied",
};

/**
 * A conversation's environment in the Sprite. Pi Durable asks every environment to flush a directory's list of names
 * (`flushDir`), which the daemon `@flydotio/pi-durable-sprites` 0.1.0 runs cannot do: its `fsync` opens for writing,
 * which a directory refuses. So it runs as a command, as the conversation's own user. Nothing in the app calls it today:
 * Pi Durable flushes directories only for JSONL storage, and the app's storage is SQLite, on the app's own disk.
 */
class SandboxEnv extends SpritesExecutionEnv {
	async flushDir(path: string, context: Context): Promise<Result<void, FileError>> {
		const absolute = await this.absolutePath(path, context);
		if (!absolute.ok) {
			return absolute;
		}
		let stderr = "";
		const ran = await this.exec(
			["python3", "-I", "-c", FLUSH_DIR_SCRIPT, absolute.value],
			{
				timeout: 60,
				onOutput: (text, _context, info) => {
					if (info.stream === "stderr") {
						stderr = (stderr + text).slice(-200);
					}
				},
			},
			context,
		);
		if (!ran.ok) {
			const code = ran.error.code === "aborted" ? "aborted" : "unknown";
			return err(
				new FileError(code, `Cannot flush ${absolute.value}: ${ran.error.message}`, absolute.value, ran.error),
			);
		}
		if (ran.value.exitCode === 0) {
			return ok(undefined);
		}
		const name = stderr.trim().split("\n").at(-1) ?? "";
		const code = FLUSH_DIR_ERRORS[name] ?? "unknown";
		return err(new FileError(code, `Cannot flush ${absolute.value}: ${name || "failed"}`, absolute.value));
	}
}

/** How long a conversation's daemon stays up with nothing to do, so the Sprite can pause. */
const IDLE_MS = 60_000;

/** How long the setup may take, and the upload of the skills, which can be several MB. */
const SETUP_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 180_000;

/** Egress denied for every host. `{ rules: [] }` would mean no enforcement at all, not deny-all. */
const DENY_ALL = { rules: [{ domain: "*", action: "deny" as const }] };

/** `setup` exits with this when the Sprite already belongs to another database. */
const OTHER_OWNER = 3;

/**
 * `enter <id> <program> [args...]`: run `program` as conversation `id`'s user, in its directory and its own
 * namespaces. The user and the directory are created on the first start, so a deleted directory comes back empty.
 * Namespaces are part of the boundary, not hardening: `/.sprite/api.sock` is world-writable and manages the whole
 * Sprite's checkpoints and services, so a conversation must not see `/.sprite`. Any step that fails stops the start.
 */
export const ENTER_SCRIPT = `#!/bin/bash
# Written by Mamilou (src/agent/sandbox.ts) at every start; edit it there.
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
 * Run as root once per process: the directories, the launcher, the owner marker, and the removal of erased
 * conversations. `$1` is the launcher in base64, `$2` this database's owner ID, and the rest the IDs of conversations the
 * thread purge erased, whose user and directory go, and whose processes are killed. It prints the version of the skills
 * in place, so they are sent only when they changed (`SKILLS_SCRIPT`). Before the owner check it only makes sure the
 * folders exist and `/home/sprite` is private: a Sprite that belongs to another database is otherwise left as it is.
 */
export const SETUP_SCRIPT = `set -euo pipefail
install -d -o root -g root -m 0755 /opt/mamilou /opt/mamilou/bin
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
	pkill -KILL -u "c$id" || true
	# What it left anywhere else on the disk, a world-writable folder the launcher does not make private: its ID, and so
	# its uid, can come back, and the conversation that gets it must not find these.
	find / -xdev -uid "$((100000 + id))" -delete 2>/dev/null || true
	# A folder of its that holds another's file cannot go: it becomes root's.
	find / -xdev -uid "$((100000 + id))" -exec chown root:root {} + 2>/dev/null || true
	if getent passwd "c$id" >/dev/null; then userdel -f "c$id"; fi
	if getent group "c$id" >/dev/null; then groupdel "c$id"; fi
	rm -rf -- "/work/$id" "/work/.tmp/$id"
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

/**
 * Run as root after the setup, only when the skills in place are not this version: stdin is the skills as a tar archive,
 * unpacked beside the installed ones and swapped in. `$1` is this database's owner ID, checked again, and `$2` the
 * version, written beside them.
 */
export const SKILLS_SCRIPT = `set -euo pipefail
if [ "$(cat /opt/mamilou/owner 2>/dev/null || true)" != "$1" ]; then
	echo "this Sprite belongs to another Mamilou database" >&2
	exit ${OTHER_OWNER}
fi
skills=${SANDBOX_SKILLS_DIR}
rm -rf "$skills.new" "$skills.old"
install -d -o root -g root -m 0755 "$skills.new"
tar -x -m --no-same-owner -C "$skills.new"
printf %s "$2" > "$skills.new/.version"
if [ -e "$skills" ]; then mv "$skills" "$skills.old"; fi
mv "$skills.new" "$skills"
rm -rf "$skills.old"
`;

/**
 * The sandbox's state in the database. `owner` is this database's ID in its Sprite: conversation IDs start at 1 in every
 * database, so a second database pointed at the same Sprite (a development copy) would open the first one's `/work/1`,
 * and the marker makes it fail instead. `forget` lists the conversations the thread purge erased whose user and
 * directory may still be in the Sprite; a document written before it existed has none.
 */
const SandboxState = defineDoc<{ owner: string; forget?: number[] }>({
	kind: "app.sandbox",
	version: 1,
	scope: "session",
	initial: () => ({ owner: "", forget: [] }),
	checkpointWhen: () => true,
});

/**
 * This database's owner ID, made on the first call, and the conversations whose Sprite directories still have to go,
 * `erased` among them. Recorded even without a Sprite, so one configured later still removes them; and recorded before
 * the root is opened, because the root's ID comes back when every conversation was erased, and the new root must not
 * find the old one's files. A short commit, with no network call inside.
 */
export async function sandboxState(
	harness: Pick<Harness, "commit">,
	erased: readonly ConversationId[],
	context: Context,
): Promise<{ owner: string; forget: ConversationId[] }> {
	return harness.commit(async (tx) => {
		const doc = await tx.doc(SandboxState);
		if (doc.owner === "") {
			doc.owner = randomUUID();
		}
		const forget = [...new Set([...(doc.forget ?? []), ...erased])].sort((a, b) => a - b);
		if (erased.length > 0) {
			doc.forget = forget;
		}
		return { owner: doc.owner, forget: forget as ConversationId[] };
	}, context);
}

/** Drop conversations from the list once their user and directory are gone from the Sprite. */
export async function sandboxForgotten(
	harness: Pick<Harness, "commit">,
	removed: readonly ConversationId[],
	context: Context,
): Promise<void> {
	await harness.commit(async (tx) => {
		const doc = await tx.doc(SandboxState);
		doc.forget = (doc.forget ?? []).filter((id) => !removed.includes(id as ConversationId));
	}, context);
}

/** A conversation's working directory and home in the Sprite. */
export function conversationDir(id: ConversationId): string {
	if (!Number.isSafeInteger(id) || id < 0) {
		throw new Error(`not a conversation id: ${id}`);
	}
	return `/work/${id}`;
}

/** The command that starts conversation `id`'s daemon: `sudo` runs the launcher, which runs the daemon as its user. */
export function launchCommand(id: ConversationId, daemon: string, token: string): [string, string[]] {
	return ["sudo", ["-n", ENTER, String(id), daemon, "serve", "--token", token]];
}

export type Sandbox = {
	/**
	 * The conversation's environment, for `HarnessOptions.env`. Pi Durable asks for it at every model turn and before
	 * every tool call, whatever the tool, so it calls nothing: the Sprite is set up, and the conversation's daemon
	 * started, by the environment's first operation, which only `bash`, `read`, `write` and `edit` perform.
	 */
	env(target: EnvTarget): ExecutionEnv;
	/**
	 * The environment of conversation 0, which no conversation is (their IDs start at 1): its own user and directory,
	 * behind the same launcher, where the app reads a library's file to describe it (`describe.ts`). `scripts/sprite.sh
	 * check` runs as it too, so each job works in a temporary directory of its own.
	 */
	worker(): ExecutionEnv;
	/**
	 * Set the Sprite up now, removing the erased conversations' users and directories, rather than at the first command.
	 * For the start, in the background: it rejects when the Sprite cannot be reached, and the next command tries again.
	 */
	prepare(): Promise<void>;
	/** Stop every daemon, which kills the commands they still run. */
	close(): void;
};

export type SandboxOptions = {
	token: string;
	name: string;
	/** From `sandboxState()`: written into the Sprite the first time, checked every time after. */
	owner: string;
	/** From `sandboxState()`: erased conversations whose user and directory the setup removes. */
	forget?: readonly ConversationId[];
	/** Called once the setup removed them, to drop them from the list. */
	onForgotten?: (removed: readonly ConversationId[]) => void;
	/** The skills' files (`skills.ts`), which the setup installs in the Sprite's skills folder. */
	skills?: readonly SandboxFile[];
	/** The Sprites API; tests pass a fake. */
	client?: Pick<SpritesClient, "sprite" | "getSprite" | "createSprite">;
	/** Uploads the daemon and returns its path in the Sprite; tests pass a fake. */
	deploy?: (sprite: Sprite) => Promise<string>;
};

export function openSandbox(options: SandboxOptions): Sandbox {
	const client = options.client ?? new SpritesClient(options.token);
	const deploy = options.deploy ?? deployDaemon;
	// A handle: naming a Sprite calls nothing, and the setup makes sure it exists before the first daemon starts.
	const sprite = client.sprite(options.name);
	const conversations = new Map<ConversationId, { connection: DaemonConnection; env: SandboxEnv }>();

	// Set up once per process and shared by every daemon that starts meanwhile; a failure is retried by the next
	// operation rather than remembered. Every daemon waits for it, so an erased conversation's directory is gone before a
	// conversation with its ID (a new root) can run anything.
	const forget = options.forget ?? [];
	const archive = tarArchive(options.skills ?? []);
	const skills = { archive, version: createHash("sha256").update(archive).digest("hex").slice(0, 16) };
	let ready: Promise<void> | undefined;
	function setUp(): Promise<void> {
		ready ??= prepare(client, sprite, options.owner, forget, skills).then(
			() => {
				if (forget.length > 0) {
					console.log(`sandbox: removed ${forget.length} erased conversation(s) from Sprite ${sprite.name}`);
					options.onForgotten?.(forget);
				}
			},
			(error: unknown) => {
				ready = undefined;
				throw error;
			},
		);
		return ready;
	}

	function envOf(id: ConversationId): ExecutionEnv {
		let conversation = conversations.get(id);
		if (conversation === undefined) {
			const connection = new DaemonConnection({
				// The conversation's first operation, and the first after an idle stop: the Sprite is set up if this
				// process has not done it yet, then the daemon starts. A failure fails that operation only.
				open: async (token) => {
					await setUp();
					return openDaemonAs(sprite, deploy, id, token);
				},
				idleTimeoutMs: IDLE_MS,
				onLog: (text) => console.error(`[sandbox ${id}] ${text.trimEnd()}`),
			});
			conversation = { connection, env: new SandboxEnv({ sprite, connection, cwd: conversationDir(id) }) };
			conversations.set(id, conversation);
		}
		return conversation.env;
	}

	return {
		env: (target) => envOf(target.conversationId),
		worker: () => envOf(0 as ConversationId),
		prepare: setUp,
		close() {
			for (const { connection } of conversations.values()) {
				connection.close();
			}
			conversations.clear();
		},
	};
}

/**
 * Create the Sprite if it is missing, deny its egress, install the launcher, and send the skills if the Sprite does not
 * have this version of them. Never inside a commit: these are network calls. The privileges policy stays unset: every
 * profile drops the capabilities the launcher needs, and `noNewPrivileges` stops `sudo`; each conversation gets the
 * per-process version from `setpriv` instead.
 */
async function prepare(
	client: NonNullable<SandboxOptions["client"]>,
	sprite: Sprite,
	owner: string,
	forget: readonly ConversationId[],
	skills: { archive: Buffer; version: string },
): Promise<void> {
	const name = sprite.name;
	await ensureExists(client, name);
	await sprite.updateNetworkPolicy(DENY_ALL);
	const launcher = Buffer.from(ENTER_SCRIPT).toString("base64");
	const setup = await run(sprite, "sudo", [
		"-n",
		"bash",
		"-c",
		SETUP_SCRIPT,
		"setup",
		launcher,
		owner,
		...forget.map(String),
	]);
	checkExit(name, "setting up", setup);
	if (setup.stderr.includes(NO_PYTHON)) {
		console.warn(
			`sandbox: Sprite ${name} has no ${PYTHON_DIR}, so the skills' Python libraries are missing: run scripts/sprite.sh bootstrap ${name}`,
		);
	}
	if (setup.stdout.trim() === skills.version) {
		return;
	}
	const upload = await run(
		sprite,
		"sudo",
		["-n", "bash", "-c", SKILLS_SCRIPT, "skills", owner, skills.version],
		skills.archive,
	);
	checkExit(name, "installing the skills in", upload);
}

function checkExit(name: string, doing: string, result: { exitCode: number; stderr: string }): void {
	if (result.exitCode === OTHER_OWNER) {
		throw new Error(`Sprite ${name} belongs to another Mamilou database: give this one its own SPRITE_NAME`);
	}
	if (result.exitCode !== 0) {
		throw new Error(`${doing} Sprite ${name} failed (exit ${result.exitCode}): ${result.stderr.trim()}`);
	}
}

async function ensureExists(client: NonNullable<SandboxOptions["client"]>, name: string): Promise<void> {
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

/** A file the setup installs in the Sprite's skills folder, by its path there (`pdf/scripts/fill.py`). */
export type SandboxFile = { path: string; bytes: Uint8Array; executable: boolean };

const BLOCK = 512;
/** Every entry's time, so the same files always make the same archive, and the same version. */
const ARCHIVE_TIME = 1_767_225_600;

/**
 * A path as a ustar header holds it: whole in the name field up to 100 bytes, else split at a slash into a prefix of
 * up to 155 bytes and a name of up to 100. `undefined` when it does not fit either way.
 */
function tarPath(path: string): { prefix: string; name: string } | undefined {
	if (Buffer.byteLength(path) <= 100) {
		return { prefix: "", name: path };
	}
	const cut = [...path.matchAll(/\//g)]
		.map((match) => match.index)
		.find((at) => Buffer.byteLength(path.slice(0, at)) <= 155 && Buffer.byteLength(path.slice(at + 1)) <= 100);
	return cut === undefined ? undefined : { prefix: path.slice(0, cut), name: path.slice(cut + 1) };
}

/** Whether a file at this path, and each folder above it, fits in the skills archive. */
export function fitsArchive(path: string): boolean {
	const segments = path.split("/");
	return segments.every(
		(_, depth) =>
			tarPath(depth === segments.length - 1 ? path : `${segments.slice(0, depth + 1).join("/")}/`) !== undefined,
	);
}

/** A ustar header. */
function tarHeader(path: string, size: number, mode: number, type: "0" | "5"): Buffer {
	const split = tarPath(path);
	if (split === undefined) {
		throw new Error(`path too long for the skills archive: ${path}`);
	}
	const { prefix, name } = split;
	const block = Buffer.alloc(BLOCK);
	const octal = (value: number, offset: number, length: number) =>
		block.write(`${value.toString(8).padStart(length - 1, "0")}\0`, offset, length, "ascii");
	block.write(name, 0, 100, "utf8");
	octal(mode, 100, 8);
	octal(0, 108, 8);
	octal(0, 116, 8);
	octal(size, 124, 12);
	octal(ARCHIVE_TIME, 136, 12);
	block.write(type, 156, 1, "ascii");
	block.write("ustar\0", 257, 6, "ascii");
	block.write("00", 263, 2, "ascii");
	block.write("root", 265, 32, "ascii");
	block.write("root", 297, 32, "ascii");
	block.write(prefix, 345, 155, "utf8");
	// The checksum counts its own field as spaces.
	block.write("        ", 148, 8, "ascii");
	const sum = block.reduce((total, byte) => total + byte, 0);
	block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
	return block;
}

/** The files as a tar archive, their folders first, root-owned, readable by all and executable where they were. */
export function tarArchive(files: readonly SandboxFile[]): Buffer {
	const parts: Buffer[] = [];
	const folders = new Set<string>();
	for (const file of files) {
		const segments = file.path.split("/");
		if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
			throw new Error(`not a relative path: ${file.path}`);
		}
		for (let depth = 1; depth < segments.length; depth++) {
			const folder = segments.slice(0, depth).join("/");
			if (!folders.has(folder)) {
				folders.add(folder);
				parts.push(tarHeader(`${folder}/`, 0, 0o755, "5"));
			}
		}
		parts.push(tarHeader(file.path, file.bytes.length, file.executable ? 0o755 : 0o644, "0"));
		parts.push(Buffer.from(file.bytes), Buffer.alloc((BLOCK - (file.bytes.length % BLOCK)) % BLOCK));
	}
	parts.push(Buffer.alloc(2 * BLOCK));
	return Buffer.concat(parts);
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
