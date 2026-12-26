// The few calls of Docker's Engine API the local sandbox needs (`sandbox-docker.ts`), over Docker's unix socket.
//
// The app never runs the `docker` command, which its image does not have, and needs no library for this: Node's HTTP
// client speaks to the socket. Every call goes through API version 1.45, Docker Engine 26's, the first that mounts one
// subfolder of a volume. An engine whose API is older is refused, rather than let mount the whole volume, with every
// conversation's folder, into each container: an older Docker refuses that version itself, but Podman takes it, and
// leaves out what it does not know.

import http from "node:http";
import type { Socket } from "node:net";
import { PassThrough, type Readable, type Writable } from "node:stream";

const API_VERSION = "1.45";

/** How long a call to Docker may take; the wait for a container's end then lasts as long as it runs. */
const CALL_TIMEOUT_MS = 30_000;

/** Docker answered a call with an error. */
export class DockerError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

/** A container that is running, attached: its standard streams, and how it ended once it is gone. */
export type ContainerProcess = {
	id: string;
	/** The container's stdin. Its end, a half-close of the attach connection, closes the container's stdin. */
	stdin: Writable;
	stdout: Readable;
	stderr: Readable;
	/**
	 * Its exit code once it is removed and every byte it printed was read, or `null` when Docker could not say (the
	 * connection to Docker was lost).
	 */
	exited: Promise<number | null>;
};

/**
 * A new container's configuration, as `POST /containers/create` takes it. Always created to be attached with stdin
 * open once (its end closes the container's stdin) and removed when it exits.
 */
export type ContainerConfig = {
	Image: string;
	Entrypoint: string[];
	Cmd: string[];
	User: string;
	WorkingDir: string;
	Env: string[];
	Labels: Record<string, string>;
	HostConfig: Record<string, unknown>;
};

/**
 * Splits Docker's multiplexed stream, a container's stdout and stderr without a terminal: frames of an 8-byte header
 * (the stream, 1 for stdout and 2 for stderr, three zero bytes, and the length, big-endian) and that many bytes. Takes
 * chunks cut anywhere; `onFrame` gets each frame's stream and bytes.
 */
export function demuxer(onFrame: (stream: number, bytes: Buffer) => void): (chunk: Buffer) => void {
	let pending: Buffer = Buffer.alloc(0);
	return (chunk) => {
		pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
		while (pending.length >= 8) {
			const length = pending.readUInt32BE(4);
			if (pending.length < 8 + length) {
				return;
			}
			const stream = pending[0] ?? 1;
			const bytes = pending.subarray(8, 8 + length);
			pending = pending.subarray(8 + length);
			onFrame(stream, bytes);
		}
	};
}

/** Docker's Engine API at the unix socket `socket`. */
export class DockerEngine {
	readonly socket: string;

	constructor(socket: string) {
		this.socket = socket;
	}

	/**
	 * The architecture of `image`'s programs, as Go names it (`amd64`, `arm64`), which an emulated image does not share
	 * with the host. Fails when Docker does not have it, or when its API is older than 1.45.
	 */
	async imageArch(image: string): Promise<string> {
		const inspected = (await this.#call("GET", `/images/${encodeURI(image)}/json`)) as { Architecture?: unknown };
		return String(inspected.Architecture);
	}

	/** Make the volume, or find it there as it is. */
	async createVolume(name: string, labels: Record<string, string>): Promise<void> {
		await this.#call("POST", "/volumes/create", { body: { Name: name, Labels: labels } });
	}

	/** The IDs of the containers that have all these labels, running or not. */
	async containers(labels: Record<string, string>): Promise<string[]> {
		const filters = JSON.stringify({ label: Object.entries(labels).map(([key, value]) => `${key}=${value}`) });
		const found = await this.#call("GET", "/containers/json", { query: { all: "1", filters } });
		return Array.isArray(found) ? found.map((container: { Id?: unknown }) => String(container.Id)) : [];
	}

	/** Stop and remove the container at once. One that is gone, or already being removed, is fine. */
	async remove(container: string): Promise<void> {
		try {
			await this.#call("DELETE", `/containers/${encodeURIComponent(container)}`, { query: { force: "1" } });
		} catch (error) {
			if (!(error instanceof DockerError && (error.status === 404 || error.status === 409))) {
				throw error;
			}
		}
	}

	/**
	 * Create the container `name` (a random name if none), attach to its streams, and start it. Attached before it
	 * starts, so nothing it prints is lost. One that fails to start is removed.
	 */
	async spawn(name: string | undefined, config: ContainerConfig): Promise<ContainerProcess> {
		const created = (await this.#call("POST", "/containers/create", {
			query: name === undefined ? {} : { name },
			body: {
				...config,
				AttachStdin: true,
				AttachStdout: true,
				AttachStderr: true,
				OpenStdin: true,
				StdinOnce: true,
				Tty: false,
				HostConfig: { ...config.HostConfig, AutoRemove: true },
			},
		})) as { Id?: unknown; Warnings?: unknown };
		const id = String(created.Id);
		if (Array.isArray(created.Warnings) && created.Warnings.length > 0) {
			console.warn(`sandbox: Docker warns about container ${name ?? id}: ${created.Warnings.join(" ")}`);
		}
		try {
			const socket = await this.#attach(id);
			try {
				const waited = await this.#waitRemoved(id);
				await this.#call("POST", `/containers/${id}/start`);
				return { id, ...streamsOf(socket, waited.code) };
			} catch (error) {
				socket.destroy();
				throw error;
			}
		} catch (error) {
			await this.remove(id).catch(() => {});
			throw error;
		}
	}

	/**
	 * Wait for the container's removal. Resolves once Docker is waiting, which it says by sending the answer's headers
	 * before the container even starts, with the exit code to come: `null` if the wait failed.
	 */
	#waitRemoved(id: string): Promise<{ code: Promise<number | null> }> {
		return new Promise((resolve, reject) => {
			const request = http.request(
				{
					socketPath: this.socket,
					method: "POST",
					path: `/v${API_VERSION}/containers/${id}/wait?condition=removed`,
					agent: false,
					timeout: CALL_TIMEOUT_MS,
				},
				(response) => {
					// Then it lasts as long as the container runs.
					request.setTimeout(0);
					const status = response.statusCode ?? 0;
					const code = readBody(response).then((text) => {
						if (status < 200 || status >= 300) {
							throw this.#error(status, text, "POST", "wait");
						}
						const answer = JSON.parse(text) as { StatusCode?: unknown };
						return typeof answer.StatusCode === "number" ? answer.StatusCode : null;
					});
					if (status < 200 || status >= 300) {
						code.catch(reject);
						return;
					}
					resolve({ code: code.catch(() => null) });
				},
			);
			request.on("timeout", () => request.destroy(new Error(`Docker did not wait within ${CALL_TIMEOUT_MS / 1000} s`)));
			request.on("error", (error) => reject(this.#unreachable(error)));
			request.end();
		});
	}

	/** The container's streams, on a connection Docker hijacks after answering `101 UPGRADED`. */
	#attach(id: string): Promise<Socket> {
		return new Promise((resolve, reject) => {
			const request = http.request({
				socketPath: this.socket,
				method: "POST",
				path: `/v${API_VERSION}/containers/${id}/attach?stream=1&stdin=1&stdout=1&stderr=1`,
				headers: { Connection: "Upgrade", Upgrade: "tcp" },
				agent: false,
				timeout: CALL_TIMEOUT_MS,
			});
			request.on("upgrade", (_response, socket: Socket, head: Buffer) => {
				socket.setTimeout(0);
				if (head.length > 0) {
					socket.unshift(head);
				}
				resolve(socket);
			});
			request.on("response", (response) => {
				readBody(response).then(
					(body) => reject(this.#error(response.statusCode ?? 0, body, "POST", "attach")),
					reject,
				);
			});
			request.on("timeout", () =>
				request.destroy(new Error(`Docker did not attach within ${CALL_TIMEOUT_MS / 1000} s`)),
			);
			request.on("error", (error) => reject(this.#unreachable(error)));
			request.end();
		});
	}

	/** One call, and its JSON answer or a `DockerError`. */
	#call(
		method: string,
		path: string,
		options: { query?: Record<string, string>; body?: unknown } = {},
	): Promise<unknown> {
		const query = new URLSearchParams(options.query ?? {}).toString();
		const body = options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body));
		return new Promise((resolve, reject) => {
			const request = http.request(
				{
					socketPath: this.socket,
					method,
					path: `/v${API_VERSION}${path}${query === "" ? "" : `?${query}`}`,
					headers: body === undefined ? {} : { "Content-Type": "application/json", "Content-Length": body.length },
					agent: false,
					timeout: CALL_TIMEOUT_MS,
				},
				(response) => {
					const refused = tooOld(response);
					if (refused !== undefined) {
						response.resume();
						reject(refused);
						return;
					}
					readBody(response).then((text) => {
						const status = response.statusCode ?? 0;
						if (status < 200 || status >= 300) {
							reject(this.#error(status, text, method, path));
							return;
						}
						try {
							resolve(text === "" ? {} : JSON.parse(text));
						} catch {
							reject(new DockerError(status, `Docker answered ${method} ${path} with no JSON`));
						}
					}, reject);
				},
			);
			request.on("timeout", () =>
				request.destroy(new Error(`Docker did not answer ${method} ${path} within ${CALL_TIMEOUT_MS / 1000} s`)),
			);
			request.on("error", (error) => reject(this.#unreachable(error)));
			request.end(body);
		});
	}

	#error(status: number, text: string, method: string, path: string): DockerError {
		let said = text.trim();
		try {
			const message = (JSON.parse(text) as { message?: unknown }).message;
			if (typeof message === "string") {
				said = message;
			}
		} catch {
			// Not JSON: the text as it is.
		}
		return new DockerError(status, `Docker answered ${status} to ${method} ${path}: ${said.slice(0, 300)}`);
	}

	/** Why the socket could not be reached, in words that say what to fix. */
	#unreachable(error: Error): Error {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") {
			return new Error(`no Docker socket at ${this.socket}: is Docker running, and DOCKER_SOCKET its socket?`);
		}
		if (code === "EACCES") {
			return new Error(`the app may not use Docker's socket at ${this.socket}: give its user the socket's group`);
		}
		if (code === "ECONNREFUSED") {
			return new Error(`Docker does not answer at ${this.socket}`);
		}
		return error;
	}
}

/** Why the engine that gave an answer can't run the sandbox: the API it speaks, as each answer says, is too old. */
function tooOld({ headers }: http.IncomingMessage): Error | undefined {
	const speaks = headers["api-version"];
	if (typeof speaks !== "string" || speaks.localeCompare(API_VERSION, "en", { numeric: true }) >= 0) {
		return undefined;
	}
	const needs = `the sandbox needs Docker Engine 26 or later (API ${API_VERSION})`;
	return new Error(
		headers["libpod-api-version"] === undefined
			? `${needs}, and ${headers.server ?? "this one"} speaks API ${speaks}`
			: `${needs}: Podman, which speaks API ${speaks}, does not work`,
	);
}

function readBody(response: http.IncomingMessage): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		response.on("data", (chunk: Buffer) => chunks.push(chunk));
		response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		response.on("error", reject);
		response.on("close", () => {
			if (!response.complete) {
				reject(new Error("Docker closed the connection before its answer ended"));
			}
		});
	});
}

/**
 * The attach connection as a process's streams: writes go to the container's stdin, and what it reads is split into
 * stdout and stderr. `exited` settles once the container is gone and the connection closed, so after all its output.
 */
function streamsOf(socket: Socket, waited: Promise<number | null>): Omit<ContainerProcess, "id"> {
	const stdout = new PassThrough();
	const stderr = new PassThrough();
	const split = demuxer((stream, bytes) => (stream === 2 ? stderr : stdout).write(bytes));
	socket.on("data", split);
	// Lost or reset: the container's stdin is closed with it, and its end is what `waited` says.
	socket.on("error", () => socket.destroy());
	const closed = new Promise<void>((resolve) => {
		socket.once("close", () => {
			stdout.end();
			stderr.end();
			resolve();
		});
	});
	return { stdin: socket, stdout, stderr, exited: Promise.all([waited, closed]).then(([code]) => code) };
}
