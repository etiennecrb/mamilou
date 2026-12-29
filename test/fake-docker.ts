// A fake Docker Engine API on a unix socket in a temporary folder, for the local sandbox's tests (`docker.test.ts`,
// `sandbox.test.ts`, `sandbox-app.test.ts`). It records every call, keeps containers and volumes in memory, and runs a
// container as a `Program` the test picks: the root setup's steps by their name, or for real in a scratch folder, and a
// conversation's daemon as the real pi-env daemon on this machine, or one that fails, or one that never reads the end of
// its stdin.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { packagedDaemon } from "@earendil-works/pi-env";

export type FakeCall = { method: string; path: string; version: string; query: URLSearchParams; body: unknown };

export type FakeContainer = {
	id: string;
	name: string;
	/** The body of `POST /containers/create`. */
	config: {
		Entrypoint: string[];
		Cmd: string[];
		User: string;
		Labels: Record<string, string>;
		HostConfig: {
			AutoRemove?: boolean;
			Mounts?: { Source: string; VolumeOptions?: { Subpath?: string } }[];
		};
		[key: string]: unknown;
	};
	started: boolean;
	/** What the app sent on its stdin. */
	stdin: Buffer[];
	/** Whether its stdin ended before it exited. */
	stdinEnded: boolean;
	exitCode?: number;
	removed: boolean;
	/** Removed by `DELETE`, rather than gone by itself once it exited. */
	removedByForce: boolean;
};

/** A container's program: what it reads, prints, and when it exits. `kill` is what a forced removal does to it. */
export type Program = (
	container: FakeContainer,
	io: {
		stdin: PassThrough;
		stdout(bytes: Buffer | string): void;
		stderr(bytes: Buffer | string): void;
		exit(code: number): void;
	},
) => { kill?: () => void } | undefined;

/**
 * The root setup's steps, named by their script's `$0`, as the scripts in `sandbox-docker.ts` would answer: each exits
 * with its code in `exits`, printing "refused" when it is not 0. The setup prints the versions of the daemon and the
 * skills in place, and an install sets its version (its last argument).
 */
export function setupSteps(state: { exits: Record<string, number>; daemon: string; skills: string }): Program {
	return (container, io) => {
		const step = container.config.Entrypoint[3] ?? "";
		io.stdin.resume();
		io.stdin.on("end", () => {
			const exit = state.exits[step] ?? 0;
			if (exit !== 0) {
				io.stderr("refused\n");
			} else if (step === "setting up") {
				io.stdout(`daemon ${state.daemon}\nskills ${state.skills}\n`);
			} else if (step === "installing the daemon in") {
				state.daemon = container.config.Cmd.at(-1) ?? "";
			} else if (step === "installing the skills in") {
				state.skills = container.config.Cmd.at(-1) ?? "";
			}
			io.exit(exit);
		});
		return undefined;
	};
}

/**
 * One of the root scripts run here for real, as this user, with `args` and `input` on its stdin. The scripts' paths are
 * absolute: /work, /app and the user namespace's maps are moved into `dir`.
 */
export function runInScratch(dir: string, script: string, args: string[], input?: Buffer) {
	const moved = script
		.replaceAll("/work", `${dir}/work`)
		.replaceAll("/app", `${dir}/app`)
		.replaceAll("/proc/self", `${dir}/proc`)
		.replace(/install -d -o "?[$\w]+"? -g "?[$\w]+"? /g, "install -d ");
	return spawnSync("bash", ["-c", moved, "step", ...args], { input, encoding: "utf8" });
}

/** The user namespace's maps in `dir`, where `runInScratch` moves them: every ID, as in Docker's own, unless `map` says. */
export async function idMaps(dir: string, map = "         0          0 4294967295\n"): Promise<void> {
	await mkdir(join(dir, "proc"), { recursive: true });
	for (const name of ["uid_map", "gid_map"]) {
		await writeFile(join(dir, "proc", name), map);
	}
}

/** The root setup's steps, run in `dir` (`runInScratch`). */
export function scratchSteps(dir: string): Program {
	return (container, io) => {
		io.stdin.resume();
		io.stdin.on("end", () => {
			const script = container.config.Entrypoint[2] ?? "";
			const ran = runInScratch(dir, script, container.config.Cmd, Buffer.concat(container.stdin));
			io.stdout(ran.stdout);
			io.stderr(ran.stderr);
			io.exit(ran.status ?? 1);
		});
		return undefined;
	};
}

/**
 * The frames the app sends the daemon, with `/work` in their JSON moved to `work`: a length, a type, an ID, the JSON's
 * length, the JSON, then bytes that are left as they are.
 */
function movedTo(work: string, onFrame: (bytes: Buffer) => void): (chunk: Buffer) => void {
	let pending = Buffer.alloc(0);
	return (chunk) => {
		pending = Buffer.concat([pending, chunk]);
		while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32BE(0)) {
			const frame = pending.subarray(0, 4 + pending.readUInt32BE(0));
			pending = pending.subarray(frame.length);
			const end = 13 + frame.readUInt32BE(9);
			const json = Buffer.from(frame.toString("utf8", 13, end).replaceAll("/work/", `${work}/`));
			const header = Buffer.from(frame.subarray(0, 13));
			header.writeUInt32BE(frame.length - 4 + json.length - (end - 13), 0);
			header.writeUInt32BE(json.length, 9);
			onFrame(Buffer.concat([header, json, frame.subarray(end)]));
		}
	};
}

/** A daemon that cannot start: it exits at once, as the Sprite's fake fails its spawn. */
export const failingDaemon: Program = (_container, io) => {
	queueMicrotask(() => io.exit(1));
	return undefined;
};

/**
 * The real pi-env daemon, built for this machine, run with the container's arguments in `cwd`. With `deaf`, it never
 * learns that its stdin ended, as a daemon stuck in a command would not stop. With `work`, that folder is its `/work`.
 */
export function realDaemon(cwd: string, options: { deaf?: boolean; work?: string } = {}): Program {
	return (container, io) => {
		const binary = packagedDaemon({ platform: process.platform as "linux", arch: process.arch as "x64" });
		const child: ChildProcess = spawn(binary, container.config.Cmd, { cwd, stdio: ["pipe", "pipe", "pipe"] });
		const write = (bytes: Buffer) => child.stdin?.write(bytes);
		io.stdin.on("data", options.work === undefined ? write : movedTo(options.work, write));
		if (!options.deaf) {
			io.stdin.on("end", () => child.stdin?.end());
		}
		child.stdin?.on("error", () => {});
		child.stdout?.on("data", (chunk: Buffer) => io.stdout(chunk));
		child.stderr?.on("data", (chunk: Buffer) => io.stderr(chunk));
		child.on("exit", (code) => io.exit(code ?? 137));
		return { kill: () => child.kill("SIGKILL") };
	};
}

/** One frame of Docker's multiplexed stream. */
export function frame(stream: 1 | 2, bytes: Buffer | string): Buffer {
	const body = Buffer.from(bytes);
	const header = Buffer.alloc(8);
	header[0] = stream;
	header.writeUInt32BE(body.length, 4);
	return Buffer.concat([header, body]);
}

export async function fakeDocker(options: { program: (container: FakeContainer) => Program; arch?: string }) {
	const dir = await mkdtemp(join(tmpdir(), "mamilou-docker-"));
	const socket = join(dir, "docker.sock");
	const calls: FakeCall[] = [];
	const containers = new Map<string, FakeContainer>();
	const volumes = new Map<string, Record<string, string>>();
	const attached = new Map<string, Socket>();
	const waits = new Map<string, http.ServerResponse[]>();
	const kills = new Map<string, () => void>();
	// `speaks` is the API version it says in every answer. Docker refuses a call to a newer one; Podman takes any, and
	// leaves out what it does not know.
	const state = { speaks: "1.57", podman: false, missingImage: false, lostVolume: false, chunkSize: 0 };
	let next = 0;

	const find = (key: string) =>
		containers.get(key) ?? [...containers.values()].find((container) => container.name === key && !container.removed);

	function remove(container: FakeContainer, force: boolean) {
		if (container.removed) {
			return;
		}
		container.removed = true;
		container.removedByForce = force;
		container.exitCode ??= 137;
		const answer = JSON.stringify({ StatusCode: container.exitCode });
		for (const response of waits.get(container.id) ?? []) {
			response.end(answer);
		}
		waits.delete(container.id);
		attached.get(container.id)?.end();
	}

	/** Write to the attach stream, in chunks of `state.chunkSize` bytes when set, to test the app's reassembly. */
	function send(socket: Socket | undefined, bytes: Buffer) {
		if (socket === undefined || socket.destroyed) {
			return;
		}
		const size = state.chunkSize || bytes.length;
		for (let at = 0; at < bytes.length; at += size) {
			socket.write(bytes.subarray(at, at + size));
		}
	}

	function start(container: FakeContainer) {
		container.started = true;
		const stdin = new PassThrough();
		const socket = attached.get(container.id);
		socket?.on("data", (chunk: Buffer) => {
			container.stdin.push(chunk);
			stdin.write(chunk);
		});
		socket?.on("end", () => {
			container.stdinEnded = true;
			stdin.end();
		});
		const running = options.program(container)(container, {
			stdin,
			stdout: (bytes) => send(attached.get(container.id), frame(1, bytes)),
			stderr: (bytes) => send(attached.get(container.id), frame(2, bytes)),
			exit: (code) => {
				if (container.exitCode !== undefined) {
					return;
				}
				container.exitCode = code;
				if (container.config.HostConfig.AutoRemove) {
					remove(container, false);
				}
			},
		});
		if (running?.kill !== undefined) {
			kills.set(container.id, running.kill);
		}
	}

	function reply(response: http.ServerResponse, status: number, body?: unknown) {
		response.writeHead(status, { "Content-Type": "application/json" });
		response.end(body === undefined ? undefined : JSON.stringify(body));
	}

	const server = http.createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => {
			const url = new URL(request.url ?? "/", "http://docker");
			const match = /^\/v([\d.]+)(\/.*)$/.exec(url.pathname);
			const version = match?.[1] ?? "";
			const path = match?.[2] ?? url.pathname;
			const text = Buffer.concat(chunks).toString("utf8");
			const body = text === "" ? undefined : JSON.parse(text);
			const method = request.method ?? "GET";
			calls.push({ method, path, version, query: url.searchParams, body });
			response.setHeader("Api-Version", state.speaks);
			if (state.podman) {
				response.setHeader("Libpod-Api-Version", "5.7.0");
			}
			if (!state.podman && version.localeCompare(state.speaks, "en", { numeric: true }) > 0) {
				reply(response, 400, {
					message: `client version ${version} is too new. Maximum supported API version is ${state.speaks}`,
				});
				return;
			}
			const [, kind, key, action] = path.split("/");
			const container = key === undefined ? undefined : find(decodeURIComponent(key));
			if (method === "GET" && kind === "images" && action === "json") {
				if (state.missingImage) {
					reply(response, 404, { message: `No such image: ${decodeURIComponent(key ?? "")}` });
				} else {
					reply(response, 200, { Architecture: options.arch ?? "amd64", Os: "linux" });
				}
			} else if (method === "POST" && path === "/volumes/create") {
				volumes.set(body.Name, body.Labels);
				reply(response, 201, { Name: body.Name });
			} else if (method === "GET" && path === "/containers/json") {
				const wanted: string[] = JSON.parse(url.searchParams.get("filters") ?? "{}").label ?? [];
				const listed = [...containers.values()].filter(
					(one) =>
						!one.removed &&
						wanted.every((label) => {
							const [name, value] = label.split("=");
							return one.config.Labels[name ?? ""] === value;
						}),
				);
				reply(
					response,
					200,
					listed.map((one) => ({ Id: one.id, Names: [`/${one.name}`] })),
				);
			} else if (method === "POST" && path === "/containers/create") {
				const name = url.searchParams.get("name") ?? `random-${next + 1}`;
				if (state.missingImage) {
					reply(response, 404, { message: `No such image: ${body.Image}` });
				} else if (find(name) === undefined) {
					next += 1;
					const id = `c${String(next).padStart(12, "0")}`;
					containers.set(id, {
						id,
						name,
						config: body,
						started: false,
						stdin: [],
						stdinEnded: false,
						removed: false,
						removedByForce: false,
					});
					reply(response, 201, { Id: id, Warnings: [] });
				} else {
					reply(response, 409, { message: `Conflict. The container name "/${name}" is already in use` });
				}
			} else if (kind === "containers" && container === undefined) {
				reply(response, 404, { message: `No such container: ${key}` });
			} else if (method === "POST" && action === "wait" && container !== undefined) {
				// The headers at once, as Docker sends them, so the app knows the wait is on before it starts.
				response.writeHead(200, { "Content-Type": "application/json" });
				response.flushHeaders();
				if (container.removed) {
					response.end(JSON.stringify({ StatusCode: container.exitCode }));
				} else {
					waits.set(container.id, [...(waits.get(container.id) ?? []), response]);
				}
			} else if (method === "POST" && action === "start" && container !== undefined) {
				// A volume removed while the app runs: Docker makes an empty one in its place, which has no folder to mount
				// until the setup runs again.
				const subpath = (container.config.HostConfig.Mounts ?? []).find((mount) => mount.VolumeOptions?.Subpath);
				if (container.config.Entrypoint[3] === "setting up") {
					state.lostVolume = false;
				}
				if (state.lostVolume && subpath !== undefined) {
					const missing = `/var/lib/docker/volumes/${subpath.Source}/_data/${subpath.VolumeOptions?.Subpath}`;
					reply(response, 500, {
						message: `cannot access path ${missing}: lstat ${missing}: no such file or directory`,
					});
				} else {
					start(container);
					reply(response, 204);
				}
			} else if (method === "DELETE" && container !== undefined) {
				kills.get(container.id)?.();
				remove(container, true);
				reply(response, 204);
			} else {
				reply(response, 404, { message: `no route ${method} ${path}` });
			}
		});
	});
	server.on("upgrade", (request, upgraded: Socket) => {
		const url = new URL(request.url ?? "/", "http://docker");
		const match = /^\/v([\d.]+)\/containers\/([^/]+)\/attach$/.exec(url.pathname);
		calls.push({
			method: request.method ?? "POST",
			path: `/containers/${match?.[2]}/attach`,
			version: match?.[1] ?? "",
			query: url.searchParams,
			body: undefined,
		});
		const container = match?.[2] === undefined ? undefined : find(match[2]);
		if (container === undefined) {
			upgraded.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
			return;
		}
		upgraded.write(
			"HTTP/1.1 101 UPGRADED\r\nContent-Type: application/vnd.docker.raw-stream\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n",
		);
		upgraded.on("error", () => {});
		attached.set(container.id, upgraded);
	});
	await new Promise<void>((resolve) => server.listen(socket, resolve));

	return {
		socket,
		calls,
		containers,
		volumes,
		state,
		/** Cut a running container's wait and attach connections, as a restart of Docker would. */
		drop(id: string) {
			for (const response of waits.get(id) ?? []) {
				response.destroy();
			}
			waits.delete(id);
			attached.get(id)?.destroy();
		},
		/** The containers created with this label value, oldest first. */
		labelled: (label: string, value?: string) =>
			[...containers.values()].filter((one) =>
				value === undefined ? label in one.config.Labels : one.config.Labels[label] === value,
			),
		async close() {
			for (const kill of kills.values()) {
				kill();
			}
			for (const socket of attached.values()) {
				socket.destroy();
			}
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
			await rm(dir, { recursive: true, force: true });
		},
	};
}
