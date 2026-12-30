// The sandbox on this machine's Docker: a throwaway container per conversation, for self-hosting without a Fly Sprite.
//
// A conversation's first operation starts its container, from the sandbox image, as its own user (uid 100000 + ID),
// with no network, every capability dropped, no way to gain privileges, a read-only root, a memory and process limit,
// and its own /tmp in memory. It mounts only its own folder of the work volume, at /work/<id>, and the app volume's
// daemon and skills, read-only. Its program is the conversation's pi-env daemon, whose stdin and stdout the app reaches
// through Docker's attach stream (`docker.ts`): the end of stdin stops the daemon, and the container goes with it. So a
// container lives as long as its daemon, until a minute idle; the folder stays.
//
// What it gives up next to a Sprite: the kernel is the host's, shared with every container and the app itself, so a
// kernel exploit reaches the host. And the app holds Docker's socket, which is root on the host unless Docker is
// rootless: whoever takes over the app's process takes the host.

import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { Context } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { FileError, Result } from "@earendil-works/pi-durable/env";
import { type Connection, packagedDaemon, RemoteError, RemoteExecutionEnv } from "@earendil-works/pi-env";
import type { DaemonProcess } from "@flydotio/pi-durable-sprites";
import { type ContainerConfig, type ContainerProcess, DockerEngine, DockerError } from "./docker.ts";
import {
	conversationDir,
	conversationSandbox,
	flushDir,
	NO_OWNER,
	OTHER_OWNER,
	ownerCheck,
	PYTHON_DIR,
	remoteFields,
	SANDBOX_SKILLS_DIR,
	type Sandbox,
	SandboxLost,
	type SandboxOptions,
	type StoppableConnection,
	skillsArchive,
} from "./sandbox.ts";

/** Where each container finds the daemon: the app volume's `bin`, read-only. */
const DAEMON_DIR = "/opt/mamilou/bin";

/**
 * A conversation container's limits: those of the Sprite's launcher, and the memory one Sprite would have, with no swap
 * beyond it, and two CPUs' worth of time.
 */
const MEMORY_BYTES = 1024 ** 3;
const NANO_CPUS = 2e9;
const PIDS = 1024;
const TMP = "rw,noexec,nosuid,nodev,size=256m";

/** The folder script exits with this when a conversation's user has no ID on the host. */
const UNMAPPED = 65;

/** How long a setup step may take, and one that sends the skills or the daemon. */
const SETUP_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 180_000;

/** How long a container whose stdin ended may take to exit before it is removed by force. */
const KILL_GRACE_MS = 2000;
/** How long a conversation's next container waits for its last one to go, before taking its name by force. */
const GONE_WAIT_MS = 10_000;

/**
 * Run as root once per process, with the work volume at /work and the app volume at /app: the folders, the owner
 * marker, and the removal of erased conversations' folders. `$1` is this database's owner ID, and the rest the IDs of
 * conversations the thread purge erased. It prints the versions of the daemon and the skills in place, so they are sent
 * only when they changed. Before the owner check it only makes sure the folders exist: a volume that belongs to another
 * database is otherwise left as it is.
 */
export const DOCKER_SETUP_SCRIPT = `set -euo pipefail
install -d -o root -g root -m 0711 /work
install -d -o root -g root -m 0755 /app/bin /app/skills
if [ -e /work/.owner ] && [ "$(cat /work/.owner)" != "$1" ]; then
	echo "this Docker volume belongs to another Mamilou database" >&2
	exit ${OTHER_OWNER}
fi
printf %s "$1" > /work/.owner
shift
for id in "$@"; do
	case $id in '' | *[!0-9]*) continue ;; esac
	rm -rf -- "/work/$id"
done
echo "daemon $(cat /app/bin/.version 2>/dev/null || true)"
echo "skills $(cat /app/skills/.version 2>/dev/null || true)"
`;

const OWNER_CHECK = ownerCheck("Docker volume", "/work/.owner");

/**
 * Run as root before a conversation's first container in this process: its folder, which Docker mounts only if it
 * exists, owned by its user and private. `$2` is its ID. Only root writes in /work itself, so nothing on the way is a
 * conversation's to swap. With `$3`, whatever it holds goes first: the conversation is new, and those files another's
 * (`UnusedFolder` in `sandbox.ts`). Rootless Docker and userns-remap map only their subordinate IDs (each line of
 * uid_map and gid_map is: first ID inside, first outside, how many): a user outside them exits `UNMAPPED`.
 */
export const DOCKER_FOLDER_SCRIPT = `${OWNER_CHECK}
case $2 in '' | *[!0-9]*)
	echo "not a conversation id: $2" >&2
	exit 64
	;;
esac
uid=$((100000 + $2))
for map in /proc/self/uid_map /proc/self/gid_map; do
	mapped=0
	while read -r inside _ count; do
		if [ "$uid" -ge "$inside" ] && [ "$uid" -lt $((inside + count)) ]; then mapped=1; fi
	done < "$map"
	if [ "$mapped" = 0 ]; then
		echo "ID $uid is outside $map" >&2
		exit ${UNMAPPED}
	fi
done
if [ -n "\${3:-}" ]; then rm -rf -- "/work/$2"; fi
install -d -o "$uid" -g "$uid" -m 0700 "/work/$2"
`;

/**
 * Run as root when the daemon in place is not this one: stdin is the daemon, checked against its SHA-256 (`$2`) and
 * moved into place. A container running the old one keeps it until it ends.
 */
export const DOCKER_DAEMON_SCRIPT = `${OWNER_CHECK}
cat > /app/bin/pi-env.new
if [ "$(sha256sum /app/bin/pi-env.new | cut -d' ' -f1)" != "$2" ]; then
	rm -f /app/bin/pi-env.new
	echo "the daemon arrived damaged" >&2
	exit 1
fi
chmod 0755 /app/bin/pi-env.new
mv -f /app/bin/pi-env.new /app/bin/pi-env
printf %s "$2" > /app/bin/.version
`;

/**
 * Run as root when the skills in place are not this version: stdin is the skills as a tar archive, unpacked beside the
 * installed ones and swapped in, as in a Sprite. `$2` is the version, written beside them.
 */
export const DOCKER_SKILLS_SCRIPT = `${OWNER_CHECK}
skills=/app/skills
rm -rf "$skills.new" "$skills.old"
install -d -o root -g root -m 0755 "$skills.new"
tar -x -m --no-same-owner -C "$skills.new"
printf %s "$2" > "$skills.new/.version"
if [ -e "$skills" ]; then mv "$skills" "$skills.old"; fi
mv "$skills.new" "$skills"
rm -rf "$skills.old"
`;

/** A conversation's environment in its container, which flushes a directory as a command (`flushDir`). */
class DockerEnv extends RemoteExecutionEnv {
	flushDir(path: string, context: Context): Promise<Result<void, FileError>> {
		return flushDir(this, path, context);
	}
}

export type DockerSandboxOptions = SandboxOptions & {
	/** Docker's unix socket. */
	socket: string;
	/** The sandbox image (`docker/sandbox.Dockerfile`). */
	image: string;
	/** Names the volumes, `<name>-work` and `<name>-app`, and the containers, `<name>-<id>`. */
	name: string;
	/** How long a daemon stays up with nothing to do; tests shorten it. */
	idleMs?: number;
	/** How long a container whose stdin ended may take to exit; tests shorten it. */
	killGraceMs?: number;
};

export function openDockerSandbox(options: DockerSandboxOptions): Sandbox {
	const engine = new DockerEngine(options.socket);
	const { name, image, owner } = options;
	const volumes = { work: `${name}-work`, app: `${name}-app` };
	const labels = { "mamilou.sandbox": "1", "mamilou.name": name };
	const skills = skillsArchive(options.skills ?? []);
	const killGraceMs = options.killGraceMs ?? KILL_GRACE_MS;
	/** The conversations whose folder this process made sure of. */
	const folders = new Set<ConversationId>();
	/** Each conversation's last container, settled once it is gone, so the next one can take its name. */
	const gone = new Map<ConversationId, Promise<unknown>>();
	/** Whether the containers an earlier process left are removed: later, they are this one's. */
	let swept = false;

	/** An image Docker does not have says how to make it, as Docker is never asked to pull. */
	function withImage<T>(call: Promise<T>): Promise<T> {
		return call.catch((error: unknown) => {
			if (error instanceof DockerError && error.status === 404 && /no such image/i.test(error.message)) {
				throw new Error(
					`Docker has no image ${image}: build it with docker build -f docker/sandbox.Dockerfile -t ${image} .`,
				);
			}
			throw error;
		});
	}
	const spawn = (container: string | undefined, config: ContainerConfig) => withImage(engine.spawn(container, config));

	/**
	 * A volume, or a folder in it, removed while the app ran, for the reason `why`: Docker makes an empty volume in its
	 * place, and the setup that runs again leaves every folder to be made.
	 */
	function lost(why: string, options?: ErrorOptions): SandboxLost {
		folders.clear();
		return new SandboxLost(why, options);
	}

	/**
	 * Run one of the scripts above as root in a short-lived container, with both volumes. `doing` names the step, in the
	 * script's `$0` and in the error a failure throws.
	 */
	async function runAsRoot(
		doing: string,
		script: string,
		args: string[],
		input?: Buffer,
	): Promise<{ stdout: string; stderr: string }> {
		const container = await spawn(undefined, {
			Image: image,
			Entrypoint: ["bash", "-c", script, doing],
			Cmd: args,
			User: "0:0",
			WorkingDir: "/",
			Env: ["LANG=C.UTF-8", "PATH=/usr/local/bin:/usr/bin:/bin"],
			Labels: labels,
			HostConfig: {
				...HARDENED,
				// What `install -o`, `chmod` and `rm` of a conversation's files need as root, and nothing else.
				CapAdd: ["CHOWN", "DAC_OVERRIDE", "FOWNER"],
				Mounts: [volumeMount(volumes.work, "/work"), volumeMount(volumes.app, "/app")],
			},
		});
		const timeout = input === undefined ? SETUP_TIMEOUT_MS : UPLOAD_TIMEOUT_MS;
		const timer = setTimeout(() => void engine.remove(container.id).catch(() => {}), timeout);
		try {
			const [stdout, stderr] = await Promise.all([
				text(container.stdout),
				text(container.stderr),
				send(container, input),
			]);
			const code = await container.exited;
			if (code === OTHER_OWNER) {
				throw new Error(
					`Docker volume ${volumes.work} belongs to another Mamilou database: give this one its own SANDBOX_NAME`,
				);
			}
			if (code === NO_OWNER) {
				throw lost(`Docker volume ${volumes.work} no longer has what the setup made`);
			}
			if (code === UNMAPPED) {
				throw new Error(
					`this Docker maps too few user IDs for the sandbox (${stderr.trim()}): rootless Docker and userns-remap ` +
						"need a range of at least 1,000,000 subordinate IDs for Docker's user in /etc/subuid and /etc/subgid, " +
						"then a restart of Docker",
				);
			}
			if (code !== 0) {
				throw new Error(`${doing} Docker volume ${volumes.work} failed (exit ${code ?? "unknown"}): ${stderr.trim()}`);
			}
			return { stdout, stderr };
		} finally {
			clearTimeout(timer);
		}
	}

	/**
	 * Make the volumes, run the setup, remove the containers an earlier process left (no container of this one runs
	 * before the first setup ends, and another database's are left alone), and send the daemon and the skills if the
	 * volume does not have these.
	 */
	async function prepare(forget: readonly ConversationId[]): Promise<void> {
		// The image's architecture rather than the host's: an emulated image runs the daemon built for its own.
		const daemon = await daemonFor(await withImage(engine.imageArch(image)));
		for (const volume of Object.values(volumes)) {
			await engine.createVolume(volume, labels);
		}
		const setup = await runAsRoot("setting up", DOCKER_SETUP_SCRIPT, [owner, ...forget.map(String)]);
		if (!swept) {
			for (const container of await engine.containers(labels)) {
				await engine.remove(container);
			}
			swept = true;
		}
		const installed = new Map(
			setup.stdout.split("\n").map((line) => {
				const [what, version = ""] = line.split(" ");
				return [what, version];
			}),
		);
		if (installed.get("daemon") !== daemon.sha256) {
			await runAsRoot("installing the daemon in", DOCKER_DAEMON_SCRIPT, [owner, daemon.sha256], daemon.bytes);
		}
		if (installed.get("skills") !== skills.version) {
			await runAsRoot("installing the skills in", DOCKER_SKILLS_SCRIPT, [owner, skills.version], skills.archive);
		}
	}

	/** Make conversation `id`'s folder, with `empty` whatever it holds removed first. */
	async function makeFolder(id: ConversationId, ...empty: ["empty"] | []): Promise<void> {
		await runAsRoot("making a folder in", DOCKER_FOLDER_SCRIPT, [owner, String(id), ...empty]);
		folders.add(id);
	}

	/** Start conversation `id`'s container, once its last one is gone and its folder is there. */
	async function open(id: ConversationId, token: string): Promise<DaemonProcess> {
		await Promise.race([gone.get(id), delay(GONE_WAIT_MS, undefined, { ref: false })]);
		const dir = conversationDir(id);
		if (!folders.has(id)) {
			await makeFolder(id);
		}
		const uid = 100_000 + id;
		const config = {
			Image: image,
			Entrypoint: [`${DAEMON_DIR}/pi-env`],
			Cmd: ["serve", "--token", token],
			User: `${uid}:${uid}`,
			WorkingDir: dir,
			// The launcher's environment in a Sprite, and nothing of the app's.
			Env: [
				`HOME=${dir}`,
				`USER=c${id}`,
				`LOGNAME=c${id}`,
				"SHELL=/bin/bash",
				`PATH=${PYTHON_DIR}/bin:/usr/local/bin:/usr/bin:/bin`,
				"TMPDIR=/tmp",
				"LANG=C.UTF-8",
			],
			Labels: { ...labels, "mamilou.conversation": String(id) },
			HostConfig: {
				...HARDENED,
				Mounts: [
					volumeMount(volumes.work, dir, String(id)),
					volumeMount(volumes.app, DAEMON_DIR, "bin", true),
					volumeMount(volumes.app, SANDBOX_SKILLS_DIR, "skills", true),
				],
			},
		} satisfies ContainerConfig;
		let container: ContainerProcess;
		try {
			try {
				container = await spawn(`${name}-${id}`, config);
			} catch (error) {
				if (!(error instanceof DockerError && error.status === 409)) {
					throw error;
				}
				// A container of its that outlived its daemon, such as one whose removal failed: it serves nobody now.
				await engine.remove(`${name}-${id}`);
				container = await spawn(`${name}-${id}`, config);
			}
		} catch (error) {
			const missing = error instanceof DockerError && /cannot access path|no such volume/i.test(error.message);
			throw missing ? lost(error.message, { cause: error }) : error;
		}
		gone.set(id, container.exited);
		return daemonProcess(engine, container, killGraceMs);
	}

	return conversationSandbox(options, {
		where: `Docker volume ${volumes.work}`,
		prepare,
		// No container has it mounted: the setup removed those of an earlier process, and this one started none yet.
		empty: (id) => makeFolder(id, "empty"),
		open,
		env: (id, connection) =>
			new DockerEnv({
				connection: ownConnection(connection),
				id: `docker:${name}`,
				cwd: conversationDir(id),
			}),
		...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
	});
}

/**
 * Every container's confinement: no network, no capability, no way to gain privileges, a read-only root with its own
 * /tmp in memory, and a limit on memory (with no swap beyond it), CPU and processes.
 */
const HARDENED = {
	NetworkMode: "none",
	ReadonlyRootfs: true,
	CapDrop: ["ALL"],
	SecurityOpt: ["no-new-privileges"],
	Memory: MEMORY_BYTES,
	MemorySwap: MEMORY_BYTES,
	NanoCpus: NANO_CPUS,
	PidsLimit: PIDS,
	Tmpfs: { "/tmp": TMP },
};

/**
 * A volume, or one folder of it (Docker Engine 26 and later), mounted at `target`. Never filled from the image: Docker
 * would give an empty folder the owner and mode of the image's folder at `target`, root's, before its user could use
 * it.
 */
function volumeMount(volume: string, target: string, subpath?: string, readOnly = false) {
	return {
		Type: "volume",
		Source: volume,
		Target: target,
		ReadOnly: readOnly,
		VolumeOptions: { NoCopy: true, ...(subpath === undefined ? {} : { Subpath: subpath }) },
	};
}

/**
 * `connection` as this pi-env's `Connection`, whose public interface it has: only its transport differs, and the class
 * of its failures. Those are the `RemoteError` of the pi-env `@flydotio/pi-durable-sprites` brings, another copy than
 * this one, where `RemoteExecutionEnv` would not find what the daemon said: a missing file, a command past its time
 * and a lost connection would all be unknown failures. So each failure leaves here as this copy's, with its fields.
 */
function ownConnection(connection: StoppableConnection): Connection {
	const own = async <T>(run: () => Promise<T>): Promise<T> => {
		try {
			return await run();
		} catch (error) {
			throw ownError(error);
		}
	};
	const translated: Pick<StoppableConnection, "info" | "session" | "request" | "close" | "kill"> = {
		info: (signal) => own(() => connection.info(signal)),
		session: () => own(() => connection.session()),
		request: (op, json, options) => own(() => connection.request(op, json, options)),
		close: () => connection.close(),
		kill: (id, session) => connection.kill(id, session),
	};
	return translated as unknown as Connection;
}

/** `error` as this pi-env's `RemoteError` when it is another copy's (`remoteFields`); else as it is. */
function ownError(error: unknown): unknown {
	const fields = error instanceof RemoteError ? undefined : remoteFields(error);
	return fields === undefined ? error : new RemoteError(fields);
}

/** The container as the daemon's process for `DaemonConnection`. */
function daemonProcess(engine: DockerEngine, container: ContainerProcess, killGraceMs: number): DaemonProcess {
	const events = new EventEmitter();
	void container.exited.then((code) => events.emit("exit", code));
	let killed = false;
	return {
		stdin: container.stdin,
		stdout: container.stdout,
		stderr: container.stderr,
		on: events.on.bind(events),
		once: events.once.bind(events),
		kill: () => {
			if (killed) {
				return;
			}
			killed = true;
			// The end of stdin stops the daemon, and the container with it. Removed by force only if it does not exit
			// soon, so a daemon that is still finishing is not cut short.
			container.stdin.end();
			const timer = setTimeout(() => {
				engine.remove(container.id).catch((error) => console.error("sandbox: a container was not removed", error));
			}, killGraceMs);
			timer.unref();
			void container.exited.then(() => clearTimeout(timer));
		},
	};
}

/** pi-env's name for each architecture Docker names, where pi-env ships a Linux daemon. */
const ARCHES: Record<string, "x64" | "arm64"> = { amd64: "x64", arm64: "arm64" };

/**
 * The daemon pi-env ships for an image's architecture, as Docker names it, read with `read` and hashed once: a read
 * that failed is tried again the next time.
 */
export function daemonLoader(
	read: (path: string) => Promise<Buffer>,
): (imageArch: string) => Promise<{ bytes: Buffer; sha256: string }> {
	const daemons = new Map<string, Promise<{ bytes: Buffer; sha256: string }>>();
	return (imageArch) => {
		const arch = ARCHES[imageArch];
		if (arch === undefined) {
			return Promise.reject(
				new Error(`the sandbox image is built for ${imageArch}, and the sandbox runs only on amd64 and arm64`),
			);
		}
		let daemon = daemons.get(arch);
		if (daemon === undefined) {
			daemon = read(packagedDaemon({ platform: "linux", arch })).then((bytes) => ({
				bytes,
				sha256: createHash("sha256").update(bytes).digest("hex"),
			}));
			daemons.set(arch, daemon);
			daemon.catch(() => daemons.delete(arch));
		}
		return daemon;
	};
}
const daemonFor = daemonLoader(readFile);

/** Everything a stream gives, as text. */
async function text(stream: NodeJS.ReadableStream): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of stream) {
		chunks.push(Buffer.from(chunk));
	}
	return Buffer.concat(chunks).toString("utf8");
}

/** Send `input` on the container's stdin, then end it. */
function send(container: ContainerProcess, input: Buffer | undefined): Promise<void> {
	return new Promise((resolve) => {
		container.stdin.on("error", () => resolve());
		container.stdin.end(input ?? Buffer.alloc(0), () => resolve());
	});
}
