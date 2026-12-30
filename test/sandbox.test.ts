// The sandbox, on both backends: set up once per process, a directory and a user per conversation, and a daemon per
// conversation. In a Sprite, the launcher starts each daemon; on Docker, each conversation's daemon is its own
// container. A fake Sprite stands in for the Sprites API, and a fake Docker Engine API on a unix socket
// (`fake-docker.ts`) for Docker. The real-Sprite checks are `scripts/sprite.sh check`; the real-Docker ones,
// `sandbox-docker-real.test.ts`.
import "./instance.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import {
	type ConversationId,
	createRegistry,
	Harness,
	type ToolExecutionApi,
	type ToolRegistration,
} from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { createBashTool } from "@earendil-works/pi-durable/tools";
import { packagedDaemon } from "@earendil-works/pi-env";
import { APIError, ExecError, type Sprite } from "@fly/sprites";
import { buildModels } from "../src/agent/build-models.ts";
import { workspaceNeeds } from "../src/agent/workspace-files.ts";
import { FAUX_MODELS } from "../src/config.ts";
import type { HandedOver, StoredFile } from "../src/extensions/conversations/files.ts";
import {
	conversationDir,
	type Sandbox,
	type SandboxOptions,
	sandboxForgotten,
	sandboxState,
	tarArchive,
} from "../src/extensions/sandbox/sandbox.ts";
import {
	DOCKER_DAEMON_SCRIPT,
	DOCKER_FOLDER_SCRIPT,
	DOCKER_SETUP_SCRIPT,
	DOCKER_SKILLS_SCRIPT,
	type DockerSandboxOptions,
	daemonLoader,
	openDockerSandbox,
} from "../src/extensions/sandbox/sandbox-docker.ts";
import {
	EMPTY_SCRIPT,
	ENTER_SCRIPT,
	launchCommand,
	openSpriteSandbox,
	SETUP_SCRIPT,
	SKILLS_SCRIPT,
	type SpriteSandboxOptions,
} from "../src/extensions/sandbox/sandbox-sprite.ts";
import { workspaceExtension } from "../src/extensions/sandbox/workspace.ts";
import { type FileStore, openFileStore } from "../src/shared/file-store.ts";
import { fitsArchive } from "../src/shared/tar-path.ts";
import {
	type FakeContainer,
	failingDaemon,
	fakeDocker,
	idMaps,
	type Program,
	realDaemon,
	runInScratch,
	setupSteps,
} from "./fake-docker.ts";

const context = BACKGROUND_CONTEXT;
const DAEMON = "/home/sprite/.pi/env/pi-env-0123456789abcdef";
const id = (value: number) => value as ConversationId;

/** What every sandbox here is opened with, unless a test says otherwise: conversations that used their folders. */
const OPTIONS: SandboxOptions = { owner: "owner-1", isUnused: async () => false, onEmptied: async () => {} };

/**
 * A Sprite that records what the app asks of it. `exits` is what the root setup script, the emptying of a conversation's
 * folder and the skills' install exit with; `installed` is the skills' version the Sprite has, which the setup prints and
 * an upload sets.
 */
function fakeSprite() {
	const state = {
		exits: { setup: 0, empty: 0, skills: 0 },
		installed: "",
		execs: [] as string[][],
		uploads: [] as { args: string[]; input: Buffer | undefined }[],
		spawns: [] as string[][],
		policies: [] as unknown[],
		/** Whether a daemon starts and never answers, rather than fail to start. */
		silent: false,
	};
	const sprite = {
		name: "mamilou-test",
		async execFile(file: string, args: string[]) {
			state.execs.push([file, ...args]);
			const exitCode = state.exits[args[4] as "setup" | "empty"];
			if (exitCode !== 0) {
				throw new ExecError("Command failed", { stdout: "", stderr: "refused\n", exitCode });
			}
			return { stdout: `${state.installed}\n`, stderr: "", exitCode: 0 };
		},
		async execFileHTTP(file: string, args: string[], options: { input?: Buffer }) {
			state.uploads.push({ args: [file, ...args], input: options.input });
			if (state.exits.skills !== 0) {
				throw new ExecError("Command failed", { stdout: "", stderr: "refused\n", exitCode: state.exits.skills });
			}
			state.installed = args.at(-1) ?? "";
			return { stdout: "", stderr: "", exitCode: 0 };
		},
		async updateNetworkPolicy(policy: unknown) {
			state.policies.push(policy);
		},
		spawn(file: string, args: string[]) {
			state.spawns.push([file, ...args]);
			// No daemon here: the launch fails once its command line is recorded.
			const command = Object.assign(new EventEmitter(), {
				stdin: new PassThrough(),
				stdout: new PassThrough(),
				stderr: new PassThrough(),
				close() {},
			});
			queueMicrotask(() =>
				state.silent ? command.emit("spawn") : command.emit("error", new Error("no daemon in tests")),
			);
			return command;
		},
	};
	return { sprite: sprite as unknown as Sprite, state };
}

/**
 * A sandbox on the fake Sprite. `getSprite` replaces the API's lookup, to make the Sprite missing or the API fail;
 * `options` is what the app gives every backend.
 */
function sandboxWith(
	sprite: Sprite,
	getSprite?: () => Promise<Sprite>,
	options: Partial<SandboxOptions> = {},
): { sandbox: Sandbox; calls: { get: number; create: number } } {
	const calls = { get: 0, create: 0 };
	const sandbox = openSpriteSandbox({
		token: "test-token",
		name: "mamilou-test",
		...OPTIONS,
		client: {
			sprite: () => sprite,
			getSprite: async () => {
				calls.get += 1;
				return getSprite === undefined ? sprite : getSprite();
			},
			createSprite: async () => {
				calls.create += 1;
				return sprite;
			},
		},
		deploy: async () => DAEMON,
		...options,
	} satisfies SpriteSandboxOptions);
	return { sandbox, calls };
}

const target = (conversation: number) => ({ conversationId: id(conversation), read: {} as never });

/** An environment's first operation: it sets the sandbox up and starts the daemon, which the fakes never run. */
async function operate(env: ExecutionEnv): Promise<string> {
	try {
		const result = await env.exec("true", undefined, context);
		return result.ok ? "ran" : result.error.message;
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

/** Wait until `done` holds, for at most `ms`. */
async function until(done: () => boolean, ms = 5000): Promise<void> {
	const end = Date.now() + ms;
	while (!done()) {
		if (Date.now() > end) {
			throw new Error("timed out waiting");
		}
		await delay(10);
	}
}

/** A sandbox on one backend's fake, and what the fake saw, the same way for both. */
type Opened = {
	sandbox: Sandbox;
	/** How many calls reached the backend at all. */
	touched(): number;
	/** The arguments after the launcher of each setup run: this database's owner ID, then the erased conversations. */
	setups(): string[][];
	/** The arguments of each emptying of a conversation's folder: this database's owner ID, then the conversation. */
	emptied(): string[][];
	/** The conversations whose daemon was started. */
	daemons(): number[];
	/** Each skills install: the owner ID it checks, the version it writes, and the archive. */
	uploads(): { owner: string | undefined; version: string | undefined; input: Buffer | undefined }[];
	/** What the next setup, emptying of a folder or skills install exits with. */
	fail(step: "setup" | "empty" | "skills", exit: number): void;
	/** The skills' version the sandbox has. */
	installed(version: string): void;
	close(): Promise<void>;
};

type Backend = {
	name: string;
	where: string;
	/** With `silent`, a daemon starts and never answers, rather than fail to start. */
	open(options?: Partial<SandboxOptions>, silent?: boolean): Promise<Opened>;
};

const backends: Backend[] = [
	{
		name: "Sprite",
		where: "Sprite mamilou-test",
		async open(options, silent = false) {
			const { sprite, state } = fakeSprite();
			state.silent = silent;
			const { sandbox, calls } = sandboxWith(sprite, undefined, options);
			return {
				sandbox,
				touched: () => calls.get + state.execs.length + state.policies.length + state.spawns.length,
				// `sudo -n bash -c <script> setup <launcher>`, then the owner ID.
				setups: () => state.execs.filter((exec) => exec[5] === "setup").map((exec) => exec.slice(7)),
				emptied: () => state.execs.filter((exec) => exec[5] === "empty").map((exec) => exec.slice(6)),
				daemons: () => state.spawns.map((spawn) => Number(spawn[3])),
				uploads: () =>
					state.uploads.map((upload) => ({
						owner: upload.args.at(-2),
						version: upload.args.at(-1),
						input: upload.input,
					})),
				fail: (step, exit) => {
					state.exits[step] = exit;
				},
				installed: (version) => {
					state.installed = version;
				},
				close: async () => sandbox.close(),
			};
		},
	},
	{
		name: "Docker",
		where: "Docker volume mamilou-test-work",
		async open(options, silent = false) {
			const { docker, sandbox, steps } = await dockerWith(options, silent ? silentDaemon : failingDaemon);
			const step = (name: string) => [...docker.containers.values()].filter((one) => one.config.Entrypoint[3] === name);
			return {
				sandbox,
				touched: () => docker.calls.length,
				setups: () => step("setting up").map((one) => one.config.Cmd),
				// The same step makes a folder and empties it first, told apart by a last argument.
				emptied: () =>
					step("making a folder in")
						.filter((one) => one.config.Cmd.length === 3)
						.map((one) => one.config.Cmd.slice(0, 2)),
				daemons: () => started(docker.labelled("mamilou.conversation")).map(conversationOf),
				uploads: () =>
					step("installing the skills in").map((one) => ({
						owner: one.config.Cmd[0],
						version: one.config.Cmd[1],
						input: Buffer.concat(one.stdin),
					})),
				fail: (name, exit) => {
					const step = { setup: "setting up", empty: "making a folder in", skills: "installing the skills in" }[name];
					steps.exits[step] = exit;
				},
				installed: (version) => {
					steps.skills = version;
				},
				close: async () => {
					sandbox.close();
					await docker.close();
				},
			};
		},
	},
];

/**
 * A Docker sandbox on a fresh fake Docker. The root setup's steps answer from `steps`; a conversation's daemon is
 * `daemon`, by default one that fails to start, as the fake Sprite's does.
 */
async function dockerWith(
	options: Omit<Partial<DockerSandboxOptions>, "socket"> = {},
	daemon: Program = failingDaemon,
) {
	const steps = { exits: {} as Record<string, number>, daemon: "", skills: "" };
	const setup = setupSteps(steps);
	const docker = await fakeDocker({ program: (container) => (container.config.User === "0:0" ? setup : daemon) });
	const sandbox = openDockerSandbox({
		socket: docker.socket,
		image: "mamilou-sandbox:test",
		name: "mamilou-test",
		...OPTIONS,
		...options,
	});
	return { docker, sandbox, steps };
}

/** A daemon that starts and never answers. */
const silentDaemon: Program = (_container, io) => {
	io.stdin.resume();
	return undefined;
};

/** `bash` as a conversation has it, its files put in place before a command (`workspace.ts`). */
function inWorkspace(store: FileStore, bash: ToolRegistration): ToolRegistration {
	const wrap = workspaceExtension(workspaceNeeds(store)).wraps?.find(
		(candidate) => "tool" in candidate && candidate.tool === "bash",
	);
	assert.ok(wrap !== undefined && "tool" in wrap);
	return wrap.wrap(bash);
}

const started = (containers: FakeContainer[]) => containers.filter((one) => one.started);
const conversationOf = (container: FakeContainer) => Number(container.config.Labels["mamilou.conversation"]);

test("a conversation's directory comes from its ID, and anything else is refused", () => {
	assert.equal(conversationDir(id(7)), "/work/7");
	for (const bad of [-1, 1.5, Number.NaN]) {
		assert.throws(() => conversationDir(id(bad)), /not a conversation id/);
	}
});

for (const backend of backends) {
	test(`${backend.name}: building a conversation's environment calls nothing, so model turns and other tools never wait on the sandbox`, async () => {
		const opened = await backend.open();
		try {
			const one = opened.sandbox.env(target(1));
			const two = opened.sandbox.env(target(2));
			assert.equal(opened.sandbox.env(target(1)), one, "a conversation keeps its environment");
			assert.equal(one.cwd, "/work/1");
			assert.equal(two.cwd, "/work/2");
			assert.equal(opened.sandbox.worker().cwd, "/work/0", "the app's own work is conversation 0's");
			assert.equal(opened.touched(), 0);
		} finally {
			await opened.close();
		}
	});

	test(`${backend.name}: the first operation sets the sandbox up once, then starts each conversation's daemon`, async () => {
		const opened = await backend.open();
		try {
			await Promise.all([operate(opened.sandbox.env(target(1))), operate(opened.sandbox.env(target(2)))]);
			assert.deepEqual(opened.setups(), [["owner-1"]], "one setup for every conversation, with the owner ID");
			assert.equal(opened.uploads().length, 1, "the skills are sent once, since the sandbox had none");
			assert.deepEqual(opened.daemons().sort(), [1, 2]);
		} finally {
			await opened.close();
		}
	});

	test(`${backend.name}: a sandbox that belongs to another database fails the operation, and the next operation tries again`, async () => {
		const opened = await backend.open();
		try {
			const env = opened.sandbox.env(target(1));
			opened.fail("setup", 3);
			assert.match(await operate(env), /belongs to another Mamilou database/);
			opened.fail("setup", 1);
			assert.match(await operate(env), new RegExp(`setting up ${backend.where} failed \\(exit 1\\): refused`));
			assert.equal(opened.daemons().length, 0, "no daemon starts in a sandbox that is not set up");
			opened.fail("setup", 0);
			await operate(env);
			assert.equal(opened.setups().length, 3);
			assert.equal(opened.daemons().length, 1);
		} finally {
			await opened.close();
		}
	});

	test(`${backend.name}: erased conversations are removed by the setup, before any daemon starts, then dropped from the list`, async () => {
		const dropped: (readonly ConversationId[])[] = [];
		const opened = await backend.open({ forget: [id(1), id(9)], onForgotten: (removed) => dropped.push(removed) });
		try {
			await operate(opened.sandbox.env(target(1)));
			assert.deepEqual(opened.setups(), [["owner-1", "1", "9"]], "the IDs follow the owner ID");
			assert.deepEqual(dropped, [[1, 9]]);
			assert.deepEqual(opened.daemons(), [1], "conversation 1's daemon started only after its old directory went");
		} finally {
			await opened.close();
		}
	});

	test(`${backend.name}: a new conversation's folder is emptied, then its mark goes, then its daemon starts, and never again`, async () => {
		const unused = new Set([id(7)]);
		const asked: ConversationId[] = [];
		const whenEmptied: unknown[] = [];
		const opened = await backend.open({
			isUnused: async (conversation) => {
				asked.push(conversation);
				return unused.has(conversation);
			},
			onEmptied: async (conversation) => {
				whenEmptied.push([opened.emptied(), opened.daemons()]);
				unused.delete(conversation);
			},
		});
		try {
			await operate(opened.sandbox.env(target(7)));
			assert.deepEqual(whenEmptied, [[[["owner-1", "7"]], []]], "emptied by then, and nothing started");
			assert.deepEqual(opened.daemons(), [7]);
			// Its next daemon, a conversation from before there were marks, and the app's own work, which has none.
			await operate(opened.sandbox.env(target(7)));
			await operate(opened.sandbox.env(target(2)));
			await operate(opened.sandbox.worker());
			assert.deepEqual(opened.daemons(), [7, 7, 2, 0]);
			assert.deepEqual(opened.emptied(), [["owner-1", "7"]]);
			assert.ok(!asked.includes(id(0)), "no mark is looked for on conversation 0");
		} finally {
			await opened.close();
		}
	});

	test(`${backend.name}: while a new conversation's folder is not emptied, or its mark not removed, no daemon starts, and the next operation tries again`, async () => {
		let marked = true;
		let failing: "read" | "removal" | undefined = "read";
		const opened = await backend.open({
			isUnused: async () => {
				assert.notEqual(failing, "read", "the mark cannot be read");
				return marked;
			},
			onEmptied: async () => {
				assert.notEqual(failing, "removal", "the mark cannot be removed");
				marked = false;
			},
		});
		try {
			const env = opened.sandbox.env(target(7));
			assert.match(await operate(env), /the mark cannot be read/);
			assert.equal(opened.emptied().length, 0);
			failing = undefined;
			opened.fail("empty", 3);
			assert.match(await operate(env), /belongs to another Mamilou database/);
			opened.fail("empty", 1);
			assert.match(await operate(env), new RegExp(`a folder in ${backend.where} failed \\(exit 1\\): refused`));
			assert.equal(marked, true, "the mark stays while the folder may still hold something");
			opened.fail("empty", 0);
			failing = "removal";
			assert.match(await operate(env), /the mark cannot be removed/);
			assert.deepEqual([opened.emptied().length, opened.daemons()], [3, []]);
			failing = undefined;
			await operate(env);
			assert.deepEqual([opened.emptied().length, opened.daemons(), marked], [4, [7], false]);
		} finally {
			await opened.close();
		}
	});

	test(`${backend.name}: what the setup made, gone while the app runs, fails that operation, and the next one sets up again`, async () => {
		const unused = new Set([id(7)]);
		const opened = await backend.open({
			isUnused: async (conversation) => unused.has(conversation),
			onEmptied: async (conversation) => {
				unused.delete(conversation);
			},
		});
		try {
			await operate(opened.sandbox.env(target(1)));
			opened.fail("empty", 66);
			assert.match(
				await operate(opened.sandbox.env(target(7))),
				new RegExp(`${backend.where} no longer has what the setup made: the next operation sets the sandbox up again`),
			);
			assert.deepEqual([opened.setups().length, opened.daemons(), unused.size], [1, [1], 1]);
			opened.fail("empty", 0);
			await operate(opened.sandbox.env(target(7)));
			assert.deepEqual([opened.setups().length, opened.daemons(), unused.size], [2, [1, 7], 0]);
		} finally {
			await opened.close();
		}
	});

	test(`${backend.name}: at startup the removal runs without a daemon, and a sandbox out of reach keeps the list for the next try`, async () => {
		const dropped: (readonly ConversationId[])[] = [];
		const opened = await backend.open({ forget: [id(4)], onForgotten: (removed) => dropped.push(removed) });
		try {
			opened.fail("setup", 255);
			await assert.rejects(opened.sandbox.prepare(), new RegExp(`setting up ${backend.where} failed`));
			assert.deepEqual(dropped, [], "nothing is dropped from the list while the directories may still be there");
			opened.fail("setup", 0);
			await opened.sandbox.prepare();
			assert.deepEqual(dropped, [[4]]);
			assert.equal(opened.daemons().length, 0, "no daemon was started");
		} finally {
			await opened.close();
		}
	});

	test(`${backend.name}: a Stop ends the wait for a daemon that is still starting, which the next command gets`, async () => {
		const opened = await backend.open({}, true);
		const dir = await mkdtemp(join(tmpdir(), "mamilou-store-"));
		try {
			const env = opened.sandbox.env(target(1));
			const bash = inWorkspace(openFileStore(dir), createBashTool());
			const api = { conversationId: id(1), env, snapshot: async () => undefined } as unknown as ToolExecutionApi;
			const stop = new AbortController();
			const run = bash.execute({ command: "true" }, api, withAbortSignal(stop.signal, context));
			await until(() => opened.daemons().length === 1);
			stop.abort();
			await assert.rejects(Promise.race([run, delay(5000, undefined, { ref: false })]), /aborted/);
			void env.exec("true", undefined, context);
			await delay(50);
			assert.deepEqual(opened.daemons(), [1], "the start went on: the next command waits for the same daemon");
		} finally {
			await opened.close();
			await rm(dir, { recursive: true });
		}
	});

	test(`${backend.name}: the skills go to the sandbox as an archive on stdin, only when it does not have this version`, async () => {
		const skills = [
			{ path: "pdf/SKILL.md", bytes: Buffer.from("---\nname: pdf\n---\n"), executable: false },
			{ path: "pdf/scripts/fill.py", bytes: Buffer.from("print(1)\n"), executable: true },
		];
		const setUp = async (files: typeof skills, installed: string) => {
			const opened = await backend.open({ skills: files });
			try {
				opened.installed(installed);
				await opened.sandbox.prepare();
				return opened.uploads();
			} finally {
				await opened.close();
			}
		};
		const first = await setUp(skills, "");
		assert.equal(first.length, 1);
		assert.deepEqual(first[0]?.input, tarArchive(skills));
		assert.equal(first[0]?.owner, "owner-1", "the install checks the owner too");
		const version = first[0]?.version ?? "";
		assert.match(version, /^[0-9a-f]{16}$/);

		assert.deepEqual(
			await setUp(skills, version),
			[],
			"the same skills make the same version, which is not sent twice",
		);

		const changed = await setUp([{ ...skills[0], bytes: Buffer.from("changed") } as (typeof skills)[0]], version);
		assert.equal(changed.length, 1);
		assert.notEqual(changed[0]?.version, version);
	});

	test(`${backend.name}: a skills install refused by another database's sandbox fails the operation with the same message`, async () => {
		for (const [exit, message] of [
			[3, /belongs to another Mamilou database/],
			[1, new RegExp(`installing the skills in ${backend.where} failed \\(exit 1\\): refused`)],
		] as const) {
			const opened = await backend.open();
			try {
				opened.fail("skills", exit);
				await assert.rejects(opened.sandbox.prepare(), message);
			} finally {
				await opened.close();
			}
		}
	});
}

test("a conversation's daemon in a Sprite is started by the launcher, through sudo, with its ID", () => {
	assert.deepEqual(launchCommand(id(7), DAEMON, "sync-token"), [
		"sudo",
		["-n", "/opt/mamilou/bin/enter", "7", DAEMON, "serve", "--token", "sync-token"],
	]);
});

test("a Sprite gets its egress denied for every host, and each daemon starts through the launcher", async () => {
	const { sprite, state } = fakeSprite();
	const { sandbox } = sandboxWith(sprite);
	await Promise.all([operate(sandbox.env(target(1))), operate(sandbox.env(target(2)))]);
	assert.deepEqual(state.execs[0]?.slice(0, 4), ["sudo", "-n", "bash", "-c"]);
	assert.deepEqual(state.policies, [{ rules: [{ domain: "*", action: "deny" }] }]);
	assert.deepEqual(
		state.spawns.map((spawn) => spawn.slice(0, 7)).sort(),
		[1, 2].map((conversation) => [
			"sudo",
			"-n",
			"/opt/mamilou/bin/enter",
			String(conversation),
			DAEMON,
			"serve",
			"--token",
		]),
	);
	sandbox.close();
});

test("the launcher is valid bash, and keeps what makes it a boundary", () => {
	const syntax = spawnSync("bash", ["-n"], { input: ENTER_SCRIPT, encoding: "utf8" });
	assert.equal(syntax.status, 0, syntax.stderr);
	assert.match(ENTER_SCRIPT, /case \$id in '' \| \*\[!0-9\]\*\)/, "the ID is checked before it names a user");
	assert.match(ENTER_SCRIPT, /-m 0700 "\$home"/, "the directory is its user's alone");
	assert.match(ENTER_SCRIPT, /unshare --net --mount --pid --fork --mount-proc/);
	assert.match(ENTER_SCRIPT, /mount -t tmpfs .* \/\.sprite\n/, "the Sprite's API socket is out of reach");
	assert.match(ENTER_SCRIPT, /--no-new-privs --bounding-set=-all/);
	assert.match(ENTER_SCRIPT, /env -i /, "commands get a fixed environment, not the exec session's");
	assert.match(ENTER_SCRIPT, / PATH=\/opt\/mamilou\/python\/bin:\/usr\/local\/bin:/, "the skills' Python comes first");
	assert.doesNotMatch(ENTER_SCRIPT, /undefined/, "no template placeholder slipped into the script");
});

test("a missing Sprite is created, and another API error fails the operation without creating one", async () => {
	const { sprite } = fakeSprite();
	const missing = sandboxWith(sprite, () => Promise.reject(new APIError("not found", { statusCode: 404 })));
	await operate(missing.sandbox.env(target(1)));
	assert.equal(missing.calls.create, 1);
	missing.sandbox.close();

	const failing = sandboxWith(sprite, () => Promise.reject(new APIError("unauthorized", { statusCode: 401 })));
	assert.match(await operate(failing.sandbox.env(target(1))), /unauthorized/);
	assert.equal(failing.calls.create, 0);
	failing.sandbox.close();
});

test("the setup script is valid bash, and removes nothing before the owner check passes", () => {
	const syntax = spawnSync("bash", ["-n"], { input: SETUP_SCRIPT, encoding: "utf8" });
	assert.equal(syntax.status, 0, syntax.stderr);
	const refused = SETUP_SCRIPT.indexOf("belongs to another Mamilou database");
	assert.ok(refused > 0 && refused < SETUP_SCRIPT.indexOf("userdel"), "another database's Sprite is left as it is");
	assert.match(
		SETUP_SCRIPT,
		/cat \/opt\/mamilou\/skills\/\.version 2>\/dev\/null \|\| true\n$/,
		"it ends by printing the skills' version",
	);
	assert.match(
		SETUP_SCRIPT,
		/case \$id in '' \| \*\[!0-9\]\*\) continue/,
		"only conversation IDs name a user to remove",
	);
	assert.match(SETUP_SCRIPT, /rm -rf -- "\/work\/\$id" "\/work\/\.tmp\/\$id"/);
	// Its ID, and so its uid, comes back: what it left in a shared folder goes, before its user does.
	const swept = SETUP_SCRIPT.indexOf('find / -xdev -uid "$((100000 + id))" -delete');
	assert.ok(swept > 0 && swept < SETUP_SCRIPT.indexOf("userdel"), "its files elsewhere go before its user");
	assert.match(SETUP_SCRIPT, /-uid "\$\(\(100000 \+ id\)\)" -exec chown root:root/, "what cannot go becomes root's");
	assert.match(
		SETUP_SCRIPT,
		/install -d -o root -g root -m 0700 \/opt\/mamilou\/emptying\n/,
		"none can hold its locks",
	);
});

test("every other folder all users may write in is listed by the setup and covered, empty, in each conversation", () => {
	const listing = SETUP_SCRIPT.indexOf("find / -xdev -path /tmp -prune");
	assert.ok(listing > SETUP_SCRIPT.indexOf("belongs to another Mamilou database"), "after the owner check");
	assert.ok(listing > SETUP_SCRIPT.lastIndexOf("done"), "after the erased conversations' files are gone");
	for (const own of ["/tmp", "/var/tmp", "/run/lock", "/work", "/opt/mamilou", "/home/sprite"]) {
		assert.ok(SETUP_SCRIPT.includes(`-path ${own} -prune -o`), `${own} is not listed`);
	}
	// The topmost of each tree only: no folder on the way to a listed one is a conversation user's to rename.
	assert.match(SETUP_SCRIPT, /-type d -perm -0002 -print0 -prune > \/opt\/mamilou\/shared\.new/);
	assert.match(SETUP_SCRIPT, /mv -f \/opt\/mamilou\/shared\.new \/opt\/mamilou\/shared\n/);
	assert.match(
		ENTER_SCRIPT,
		/while IFS= read -r -d "" shared; do\n\t\t\tif \[ -d "\$shared" \]; then mount -t tmpfs -o ro,mode=0555,size=4k mamilou-mask "\$shared"; fi\n\t\tdone < \/opt\/mamilou\/shared/,
	);
	assert.ok(ENTER_SCRIPT.indexOf('mamilou-mask "$shared"') < ENTER_SCRIPT.indexOf("exec setpriv"), "before the user");
});

test("a conversation writes nowhere another reads: /var/tmp is its own folder, /dev/shm and /run/lock its own memory", () => {
	assert.match(ENTER_SCRIPT, /mount --bind "\$tmp" \/var\/tmp/);
	assert.match(ENTER_SCRIPT, /mount -t tmpfs -o nosuid,nodev,mode=1777,size=64m mamilou-shm \/dev\/shm/);
	assert.match(ENTER_SCRIPT, /mount -t tmpfs -o nosuid,nodev,noexec,mode=1777,size=1m mamilou-lock \/run\/lock/);
});

test("root never follows a path inside a directory the conversation's user owns", () => {
	// The private /tmp is under /work/.tmp, which only root writes: in the home, the user could swap it for a symlink,
	// and root's chown and bind mount would hand them the target.
	assert.match(ENTER_SCRIPT, /^tmp=\/work\/\.tmp\/\$id$/m);
	assert.match(ENTER_SCRIPT, /install -d -o root -g root -m 0711 \/work \/work\/\.tmp\n/);
	assert.match(ENTER_SCRIPT, /mount --bind "\$tmp" \/tmp/);
	assert.doesNotMatch(ENTER_SCRIPT, /\$home\//, "nothing below the home is touched as root");
});

test("the skills install checks the owner again, then unpacks beside the old copy and swaps it in", () => {
	const syntax = spawnSync("bash", ["-n"], { input: SKILLS_SCRIPT, encoding: "utf8" });
	assert.equal(syntax.status, 0, syntax.stderr);
	const refused = SKILLS_SCRIPT.indexOf("belongs to another Mamilou database");
	assert.ok(refused > 0 && refused < SKILLS_SCRIPT.indexOf("rm -rf"), "another database's Sprite gets nothing");
	assert.match(SKILLS_SCRIPT, /skills=\/opt\/mamilou\/skills\n/);
	assert.match(
		SKILLS_SCRIPT,
		/tar -x -m --no-same-owner -C "\$skills\.new"/,
		"unpacked root-owned, beside the old ones",
	);
	assert.ok(SKILLS_SCRIPT.indexOf("tar -x") < SKILLS_SCRIPT.indexOf('mv "$skills.new" "$skills"'));
});

test("emptying a new conversation's folder in a Sprite removes all its ID left there, or what a run cut short did, and walks no disk for nothing", async () => {
	// The script run here in a scratch folder: its paths moved there, this user's files for the conversation's, and
	// stand-ins for what needs root, which keep the users and the groups as files.
	const dir = await mkdtemp(join(tmpdir(), "mamilou-empty-"));
	// A Mac has none, and the lock is then left to the machines that do.
	const flock = spawnSync("flock", ["--version"]).error === undefined;
	const standIns = `
		getent() { [ -e "${dir}/$1/$2" ]; }
		userdel() { rm "${dir}/passwd/$2"; }
		groupdel() { rm "${dir}/group/$1"; }
		pkill() { echo "$@"; }
		find() { echo walked; command find "$@"; }
		${flock ? "" : "flock() { :; }"}
	`;
	const script = `${standIns}${EMPTY_SCRIPT}`
		.replaceAll("/opt/mamilou", "/app")
		.replaceAll("find / ", `find ${dir}/disk `)
		.replaceAll('"$((100000 + id))"', String(process.getuid?.()));
	const run = (...args: string[]) => runInScratch(dir, script, args);
	const put = async (...paths: string[]) => {
		for (const path of paths) {
			await mkdir(join(dir, path, ".."), { recursive: true });
			await writeFile(join(dir, path), "");
		}
	};
	/** What is left of conversation 7, its lock aside. */
	const left = async () => (await readdir(dir, { recursive: true })).filter((path) => /^disk|^(?!app).*7/.test(path));
	try {
		assert.equal(run("owner-1", "7").status, 66, "without an owner, what the setup made is gone");
		await put("app/owner", "work/70/note.txt");
		await writeFile(join(dir, "app/owner"), "owner-1");
		await mkdir(join(dir, "app/emptying"));
		assert.deepEqual([run("owner-1", "7").status, run("owner-1", "7").stdout], [0, ""], "nothing to remove");

		await put("passwd/c7", "group/c7", "work/7/plan.txt", "work/.tmp/7/part", "disk/shared/plan.txt");
		const before = await left();
		assert.equal(run("owner-2", "7").status, 3);
		assert.equal(run("owner-1", "../7").status, 64);
		assert.deepEqual(await left(), before, "another database, or what is not an ID, removes nothing");
		const all = run("owner-1", "7");
		assert.equal(all.status, 0, all.stderr);
		assert.match(all.stdout, /^-KILL -u c7\nwalked\nwalked\n$/);
		assert.deepEqual(await left(), ["work/70", "work/70/note.txt"], "and nothing of another conversation's");

		// Cut short, it left the user, then the group, then a folder.
		for (const rest of ["passwd/c7", "group/c7", "work/7/plan.txt", "work/.tmp/7/part"]) {
			await put(rest, "disk/shared/plan.txt");
			assert.equal(run("owner-1", "7").status, 0, rest);
			assert.deepEqual(await left(), ["work/70", "work/70/note.txt"], rest);
		}

		// One that the app gave up on goes on, here for a moment: the next waits for its end, and another conversation's
		// does not.
		if (flock) {
			await put("work/7/plan.txt", "work/8/plan.txt");
			const earlier = "exec 8> /app/emptying/7; flock 8; (sleep 0.3; echo over) & exec 8>&-\n";
			const next = (id: string) => runInScratch(dir, `${earlier}${script}`, ["owner-1", id]).stdout;
			assert.equal(next("7"), "over\n-KILL -u c7\nwalked\nwalked\n");
			assert.equal(next("8"), "-KILL -u c8\nwalked\nwalked\nover\n");
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("on Docker, a conversation's container runs as its own user, with no network, no capability, a read-only root and limits", async () => {
	const { docker, sandbox } = await dockerWith();
	try {
		await operate(sandbox.env(target(3)));
		await operate(sandbox.worker());
		const [three, worker] = started(docker.labelled("mamilou.conversation"));
		assert.equal(three?.name, "mamilou-test-3");
		assert.equal(worker?.name, "mamilou-test-0", "the app's own work runs as conversation 0, the same way");
		const config = three?.config ?? assert.fail("no container");
		assert.equal(config.Image, "mamilou-sandbox:test");
		assert.equal(config.User, "100003:100003");
		assert.equal(worker?.config.User, "100000:100000");
		assert.deepEqual(config.Entrypoint, ["/opt/mamilou/bin/pi-env"]);
		assert.deepEqual(config.Cmd.slice(0, 2), ["serve", "--token"]);
		assert.equal(config.WorkingDir, "/work/3");
		assert.deepEqual(
			config.Env,
			[
				"HOME=/work/3",
				"USER=c3",
				"LOGNAME=c3",
				"SHELL=/bin/bash",
				"PATH=/opt/mamilou/python/bin:/usr/local/bin:/usr/bin:/bin",
				"TMPDIR=/tmp",
				"LANG=C.UTF-8",
			],
			"nothing of the app's environment, its keys least of all",
		);
		assert.deepEqual(config.Labels, {
			"mamilou.sandbox": "1",
			"mamilou.name": "mamilou-test",
			"mamilou.conversation": "3",
		});
		// Attached to stdin, which closes when the app ends it: the daemon stops then, and the container goes.
		assert.equal(config.OpenStdin, true);
		assert.equal(config.StdinOnce, true);
		assert.equal(config.Tty, false);
		const host = config.HostConfig as Record<string, unknown>;
		assert.equal(host.NetworkMode, "none");
		assert.equal(host.ReadonlyRootfs, true);
		assert.deepEqual(host.CapDrop, ["ALL"]);
		assert.equal(host.CapAdd, undefined);
		assert.deepEqual(host.SecurityOpt, ["no-new-privileges"]);
		assert.equal(host.Memory, 1024 ** 3);
		assert.equal(host.MemorySwap, 1024 ** 3, "no swap beyond its memory");
		assert.equal(host.NanoCpus, 2e9, "two CPUs' worth of time");
		assert.equal(host.PidsLimit, 1024);
		assert.deepEqual(host.Tmpfs, { "/tmp": "rw,noexec,nosuid,nodev,size=256m" });
		assert.equal(host.AutoRemove, true);
		assert.equal(host.Binds, undefined, "nothing of the app's own disk");
		assert.equal(host.Privileged, undefined);
	} finally {
		sandbox.close();
		await docker.close();
	}
});

test("on Docker, a conversation mounts only its own folder of the work volume, and the daemon and the skills read-only", async () => {
	const { docker, sandbox } = await dockerWith();
	try {
		await operate(sandbox.env(target(3)));
		const [three] = started(docker.labelled("mamilou.conversation"));
		assert.deepEqual((three?.config.HostConfig as { Mounts?: unknown } | undefined)?.Mounts, [
			{
				Type: "volume",
				Source: "mamilou-test-work",
				Target: "/work/3",
				ReadOnly: false,
				VolumeOptions: { NoCopy: true, Subpath: "3" },
			},
			{
				Type: "volume",
				Source: "mamilou-test-app",
				Target: "/opt/mamilou/bin",
				ReadOnly: true,
				VolumeOptions: { NoCopy: true, Subpath: "bin" },
			},
			{
				Type: "volume",
				Source: "mamilou-test-app",
				Target: "/opt/mamilou/skills",
				ReadOnly: true,
				VolumeOptions: { NoCopy: true, Subpath: "skills" },
			},
		]);
		assert.deepEqual([...docker.volumes.keys()].sort(), ["mamilou-test-app", "mamilou-test-work"]);
	} finally {
		sandbox.close();
		await docker.close();
	}
});

test("on Docker, the root setup has no network and only the capabilities to make and remove folders", async () => {
	const { docker, sandbox } = await dockerWith();
	try {
		await sandbox.prepare();
		const roots = [...docker.containers.values()].filter((one) => one.config.User === "0:0");
		assert.deepEqual(
			roots.map((one) => one.config.Entrypoint[3]),
			["setting up", "installing the daemon in", "installing the skills in"],
		);
		for (const root of roots) {
			const host = root.config.HostConfig as Record<string, unknown>;
			assert.equal(host.NetworkMode, "none");
			assert.equal(host.ReadonlyRootfs, true);
			assert.deepEqual(host.CapDrop, ["ALL"]);
			assert.deepEqual(host.CapAdd, ["CHOWN", "DAC_OVERRIDE", "FOWNER"]);
			assert.deepEqual(host.SecurityOpt, ["no-new-privileges"]);
			assert.equal(host.AutoRemove, true);
			assert.deepEqual(
				(host.Mounts as { Source: string; Target: string }[]).map((mount) => `${mount.Source}:${mount.Target}`),
				["mamilou-test-work:/work", "mamilou-test-app:/app"],
			);
		}
	} finally {
		sandbox.close();
		await docker.close();
	}
});

test("on Docker, every call goes through Engine 26's API, and an older Docker, or Podman, is refused before anything is made", async () => {
	const { docker, sandbox } = await dockerWith();
	try {
		await operate(sandbox.env(target(1)));
		assert.ok(docker.calls.length > 0);
		assert.deepEqual([...new Set(docker.calls.map((call) => call.version))], ["1.45"]);
		const again = await dockerWith({});
		again.docker.state.speaks = "1.44";
		try {
			await assert.rejects(again.sandbox.prepare(), /needs Docker Engine 26 or later \(API 1\.45\).*speaks API 1\.44/);
			Object.assign(again.docker.state, { speaks: "1.41", podman: true });
			await assert.rejects(again.sandbox.prepare(), /Podman, which speaks API 1\.41, does not work/);
			assert.deepEqual([again.docker.volumes.size, again.docker.containers.size], [0, 0]);
		} finally {
			again.sandbox.close();
			await again.docker.close();
		}
	} finally {
		sandbox.close();
		await docker.close();
	}
});

test("on Docker, an image Docker does not have fails with how to build it, and nothing is pulled", async () => {
	const { docker, sandbox } = await dockerWith();
	try {
		docker.state.missingImage = true;
		await assert.rejects(
			sandbox.prepare(),
			/Docker has no image mamilou-sandbox:test: build it with docker build -f docker\/sandbox\.Dockerfile/,
		);
		assert.ok(!docker.calls.some((call) => call.method === "POST" && call.path.startsWith("/images")));
	} finally {
		sandbox.close();
		await docker.close();
	}
});

/** A Docker sandbox whose conversations run the real pi-env daemon, here, in a temporary folder. */
async function withRealDaemon(
	options: Omit<Partial<DockerSandboxOptions>, "socket">,
	run: (fake: Awaited<ReturnType<typeof dockerWith>>, dir: string) => Promise<void>,
	daemon: { deaf?: boolean } = {},
) {
	const dir = await mkdtemp(join(tmpdir(), "mamilou-daemon-"));
	const fake = await dockerWith(options, realDaemon(dir, daemon));
	// The attach stream in three-byte pieces, so the frames reach the app cut everywhere.
	fake.docker.state.chunkSize = 3;
	try {
		await run(fake, dir);
	} finally {
		fake.sandbox.close();
		await fake.docker.close();
		await rm(dir, { recursive: true, force: true });
	}
}

test("on Docker, operations reach the daemon through the attach stream, and the end of its stdin stops it and removes its container", async () => {
	await withRealDaemon({}, async ({ docker, sandbox }, dir) => {
		const env = sandbox.env(target(1));
		const path = join(dir, "note.txt");
		assert.deepEqual(await env.writeFile(path, "hello from the container\n", context), { ok: true, value: undefined });
		assert.deepEqual(await env.readTextFile(path, context), { ok: true, value: "hello from the container\n" });
		const [container] = started(docker.labelled("mamilou.conversation"));
		assert.equal(container?.removed, false);

		sandbox.close();
		await until(() => container?.removed === true);
		assert.equal(container?.stdinEnded, true);
		assert.equal(container?.removedByForce, false, "it stopped by itself, once its stdin ended");
		assert.equal(container?.exitCode, 0);
	});
});

test("on Docker, a failure keeps the daemon's reason: a missing path is not found, and a command past its time timed out", async () => {
	await withRealDaemon({}, async ({ sandbox }, dir) => {
		const env = sandbox.env(target(1));
		const missing = join(dir, "missing");
		const read = await env.readTextFile(missing, context);
		assert.equal(read.ok ? "read" : read.error.code, "not_found");
		const listed = await env.listDir(missing, context);
		assert.equal(listed.ok ? "listed" : listed.error.code, "not_found");
		const info = await env.fileInfo(missing, context);
		assert.equal(info.ok ? "found" : info.error.code, "not_found");
		const ran = await env.exec("sleep 5", { cwd: dir, timeout: 0.2 }, context);
		assert.equal(ran.ok ? "ran" : ran.error.code, "timeout");
	});
});

test("on Docker, a file handed over is put back in a fork's folder through the daemon: under a short name, then moved whole", async (t) => {
	await withRealDaemon({}, async ({ sandbox }, dir) => {
		const env = sandbox.env(target(1));
		// The daemon runs here, in `dir`: that is the conversation's directory, not a container's /work/1.
		env.cwd = dir;
		const store = openFileStore(join(dir, ".store"));
		// More than one piece of a write, under the longest name a folder takes, in folders that are not there yet.
		const content = randomBytes(700_000);
		const { sha, size } = await store.put([content]);
		const longest = `${"n".repeat(251)}.bin`;
		const chart: StoredFile = { sha, name: "chart.bin", size, type: "application/octet-stream", origin: "artifact" };
		// And one the daemon refuses, under what is a file: let go, by what the daemon said.
		await writeFile(join(dir, "note.txt"), "a note\n");
		const doc: { files: StoredFile[]; restore?: HandedOver[] } = {
			files: [chart],
			restore: [
				{ sha, name: "chart.bin", path: "note.txt/chart.bin" },
				{ sha, name: "chart.bin", path: `out/deep/${longest}` },
			],
		};
		const api = {
			conversationId: id(1),
			env,
			snapshot: async () => doc,
			commit: async (change: (tx: unknown) => unknown) => change({ doc: async () => doc }),
		} as unknown as ToolExecutionApi;
		const bash = { name: "bash", execute: async () => ({}) } as unknown as ToolRegistration;
		const logged = t.mock.method(console, "error", () => undefined);
		await inWorkspace(store, bash).execute({}, api, context);

		assert.deepEqual(await readdir(join(dir, "out/deep")), [longest], "nothing is left under the short name");
		assert.ok((await readFile(join(dir, "out/deep", longest))).equals(content));
		assert.equal(await readFile(join(dir, "note.txt"), "utf8"), "a note\n");
		assert.equal(logged.mock.callCount(), 1);
		assert.match(String(logged.mock.calls[0]?.arguments[0]), /putting note\.txt\/chart\.bin back/);
		assert.ok(!("restore" in doc));
	});
});

test("on Docker, a daemon left idle stops through its stdin, and the next operation starts a new container with its name", async () => {
	await withRealDaemon({ idleMs: 100 }, async ({ docker, sandbox }, dir) => {
		const env = sandbox.env(target(1));
		assert.equal((await env.exists(dir, context)).ok, true);
		const [first] = started(docker.labelled("mamilou.conversation"));
		await until(() => first?.removed === true);
		assert.equal(first?.removedByForce, false);

		assert.equal((await env.exists(dir, context)).ok, true);
		const containers = started(docker.labelled("mamilou.conversation"));
		assert.equal(containers.length, 2);
		assert.equal(containers[1]?.name, "mamilou-test-1");
		const folders = [...docker.containers.values()].filter((one) => one.config.Entrypoint[3] === "making a folder in");
		assert.deepEqual(
			folders.map((one) => one.config.Cmd),
			[["owner-1", "1"]],
			"its folder is made once per process, by root, before its first container",
		);
	});
});

test("on Docker, a new conversation's folder is made and emptied in one container", async () => {
	const { docker, sandbox } = await dockerWith({ isUnused: async () => true });
	try {
		await operate(sandbox.env(target(7)));
		const folders = [...docker.containers.values()].filter((one) => one.config.Entrypoint[3] === "making a folder in");
		assert.deepEqual(
			folders.map((one) => one.config.Cmd),
			[["owner-1", "7", "empty"]],
		);
	} finally {
		sandbox.close();
		await docker.close();
	}
});

test("on Docker, a container that does not stop when its stdin ends is removed by force after a grace period", async () => {
	await withRealDaemon(
		{ killGraceMs: 100 },
		async ({ docker, sandbox }, dir) => {
			assert.equal((await sandbox.env(target(1)).exists(dir, context)).ok, true);
			const [container] = started(docker.labelled("mamilou.conversation"));
			sandbox.close();
			await until(() => container?.removed === true);
			assert.equal(container?.stdinEnded, true, "its stdin was ended first");
			assert.equal(container?.removedByForce, true);
			assert.ok(docker.calls.some((call) => call.method === "DELETE" && call.path === `/containers/${container?.id}`));
		},
		{ deaf: true },
	);
});

test("on Docker, the daemon for the image's architecture goes to the app volume only when its hash changed", async () => {
	for (const [arch, build] of [
		["amd64", "x64"],
		["arm64", "arm64"],
	] as const) {
		const steps = { exits: {} as Record<string, number>, daemon: "", skills: "" };
		const setup = setupSteps(steps);
		const docker = await fakeDocker({ program: () => setup, arch });
		try {
			const open = () =>
				openDockerSandbox({
					socket: docker.socket,
					image: "mamilou-sandbox:test",
					name: "mamilou-test",
					...OPTIONS,
				});
			const first = open();
			await first.prepare();
			first.close();
			const second = open();
			await second.prepare();
			second.close();
			const installs = [...docker.containers.values()].filter(
				(one) => one.config.Entrypoint[3] === "installing the daemon in",
			);
			const bytes = await readFile(packagedDaemon({ platform: "linux", arch: build }));
			assert.equal(installs.length, 1, `${arch}: sent once`);
			assert.deepEqual(Buffer.concat(installs[0]?.stdin ?? []), bytes);
			assert.match(installs[0]?.config.Cmd[1] ?? "", /^[0-9a-f]{64}$/);
		} finally {
			await docker.close();
		}
	}
	const other = await fakeDocker({ program: () => failingDaemon, arch: "s390x" });
	try {
		const sandbox = openDockerSandbox({ socket: other.socket, image: "x", name: "mamilou-test", ...OPTIONS });
		await assert.rejects(sandbox.prepare(), /the sandbox image is built for s390x/);
	} finally {
		await other.close();
	}
});

test("on Docker, a daemon that could not be read is read again the next time, not failed from then on", async () => {
	let reads = 0;
	const daemonFor = daemonLoader(async () => {
		reads += 1;
		if (reads === 1) {
			throw new Error("EIO");
		}
		return Buffer.from("daemon");
	});
	await assert.rejects(daemonFor("amd64"), /EIO/);
	const daemon = await daemonFor("amd64");
	assert.equal(daemon.bytes.toString(), "daemon");
	assert.equal(await daemonFor("amd64"), daemon, "and kept once read");
	assert.equal(reads, 2);
});

test("on Docker, a volume removed while the app runs fails that operation, and the next one sets up again", async () => {
	const { docker, sandbox } = await dockerWith();
	try {
		const env = sandbox.env(target(1));
		await operate(env);
		docker.state.lostVolume = true;
		assert.match(await operate(env), /cannot access path/);
		await operate(env);
		const steps = (doing: string) =>
			[...docker.containers.values()].filter((one) => one.config.Entrypoint[3] === doing).length;
		assert.equal(steps("setting up"), 2, "the setup ran again");
		assert.equal(steps("making a folder in"), 2, "and the folder was made again");
	} finally {
		sandbox.close();
		await docker.close();
	}
});

test("on Docker, a setup that runs again erases no conversation twice, and stops no container of this process", async () => {
	await withRealDaemon({ forget: [id(1)] }, async ({ docker, sandbox }, dir) => {
		// The ID of a conversation erased is used again, and its command runs as the volume goes and another one starts.
		const running = sandbox.env(target(1)).exec("sleep 1", { cwd: dir }, context);
		await until(() => started(docker.labelled("mamilou.conversation")).length === 1);
		docker.state.lostVolume = true;
		assert.match(await operate(sandbox.env(target(2))), /cannot access path/);
		await operate(sandbox.env(target(2)));
		const setups = [...docker.containers.values()].filter((one) => one.config.Entrypoint[3] === "setting up");
		assert.deepEqual(
			setups.map((one) => one.config.Cmd),
			[["owner-1", "1"], ["owner-1"]],
		);
		assert.deepEqual(await running, { ok: true, value: { exitCode: 0 } });
	});
});

test("on Docker, a user namespace too small for the conversations' users stops with what to give Docker", async () => {
	const { docker, sandbox, steps } = await dockerWith();
	try {
		steps.exits["making a folder in"] = 65;
		assert.match(
			await operate(sandbox.env(target(1))),
			/this Docker maps too few user IDs for the sandbox \(refused\): rootless Docker and userns-remap need a range of at least 1,000,000 subordinate IDs/,
		);
		assert.equal(started(docker.labelled("mamilou.conversation")).length, 0);
	} finally {
		sandbox.close();
		await docker.close();
	}
});

test("on Docker, containers an earlier process left are removed after the owner check, and another database's are left alone", async () => {
	const { docker, sandbox, steps } = await dockerWith();
	try {
		const leftover = {
			id: "left0000000001",
			name: "mamilou-test-5",
			config: {
				Entrypoint: ["/opt/mamilou/bin/pi-env"],
				Cmd: [],
				User: "100005:100005",
				Labels: { "mamilou.sandbox": "1", "mamilou.name": "mamilou-test", "mamilou.conversation": "5" },
				HostConfig: { AutoRemove: true },
			},
			started: true,
			stdin: [],
			stdinEnded: false,
			removed: false,
			removedByForce: false,
		};
		docker.containers.set(leftover.id, leftover);
		steps.exits["setting up"] = 3;
		await assert.rejects(sandbox.prepare(), /belongs to another Mamilou database: give this one its own SANDBOX_NAME/);
		assert.equal(leftover.removed, false, "another database's container is not this one's to remove");
		steps.exits["setting up"] = 0;
		await sandbox.prepare();
		assert.equal(leftover.removedByForce, true);
	} finally {
		sandbox.close();
		await docker.close();
	}
});

test("on Docker, a conversation's name still taken by an old container is freed by force", async () => {
	const { docker, sandbox } = await dockerWith();
	try {
		await sandbox.prepare();
		const stale = {
			id: "stale000000001",
			name: "mamilou-test-1",
			config: { Entrypoint: [], Cmd: [], User: "", Labels: {}, HostConfig: {} },
			started: true,
			stdin: [],
			stdinEnded: false,
			removed: false,
			removedByForce: false,
		};
		docker.containers.set(stale.id, stale);
		await operate(sandbox.env(target(1)));
		assert.equal(stale.removedByForce, true);
		assert.deepEqual(started(docker.labelled("mamilou.conversation")).map(conversationOf), [1]);
	} finally {
		sandbox.close();
		await docker.close();
	}
});

test("on Docker, the root scripts are valid bash, check the owner before they change anything, and take only IDs", () => {
	for (const script of [DOCKER_SETUP_SCRIPT, DOCKER_FOLDER_SCRIPT, DOCKER_DAEMON_SCRIPT, DOCKER_SKILLS_SCRIPT]) {
		const syntax = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
		assert.equal(syntax.status, 0, syntax.stderr);
		assert.doesNotMatch(script, /undefined/);
		const refused = script.indexOf("exit 3");
		assert.ok(refused > 0, "it refuses another database's volume");
		for (const change of ["rm -rf", "mv ", "printf %s", "cat > "]) {
			const at = script.indexOf(change);
			assert.ok(at === -1 || at > refused, `${change} only after the owner check`);
		}
	}
	assert.match(DOCKER_SETUP_SCRIPT, /case \$id in '' \| \*\[!0-9\]\*\) continue/);
	assert.match(DOCKER_SETUP_SCRIPT, /rm -rf -- "\/work\/\$id"/);
	assert.match(DOCKER_FOLDER_SCRIPT, /case \$2 in '' \| \*\[!0-9\]\*\)/);
	assert.match(DOCKER_FOLDER_SCRIPT, /install -d -o "\$uid" -g "\$uid" -m 0700 "\/work\/\$2"\n$/);
	assert.match(DOCKER_DAEMON_SCRIPT, /sha256sum/, "a damaged daemon is never moved into place");
	assert.match(DOCKER_SKILLS_SCRIPT, /tar -x -m --no-same-owner -C "\$skills\.new"/);
});

test("the root scripts on Docker do what they say, run here as this user in a scratch folder", async () => {
	const dir = await mkdtemp(join(tmpdir(), "mamilou-scripts-"));
	try {
		await idMaps(dir);
		const run = (script: string, args: string[], input?: Buffer) => runInScratch(dir, script, args, input);
		assert.equal(run(DOCKER_FOLDER_SCRIPT, ["owner-1", "7"]).status, 66, "without an owner, the volume lost its files");
		const setup = run(DOCKER_SETUP_SCRIPT, ["owner-1"]);
		assert.equal(setup.status, 0, setup.stderr);
		assert.equal(setup.stdout, "daemon \nskills \n");
		assert.equal(run(DOCKER_SETUP_SCRIPT, ["owner-2"]).status, 3, "another database is refused");

		const daemon = Buffer.from("#!/bin/sh\n");
		const sha = spawnSync("sha256sum", { input: daemon, encoding: "utf8" }).stdout.split(" ")[0] ?? "";
		assert.equal(run(DOCKER_DAEMON_SCRIPT, ["owner-1", "0".repeat(64)], daemon).status, 1, "a damaged daemon");
		assert.equal(run(DOCKER_DAEMON_SCRIPT, ["owner-1", sha], daemon).status, 0);
		assert.equal(run(DOCKER_DAEMON_SCRIPT, ["owner-2", sha], daemon).status, 3);
		assert.equal((await stat(join(dir, "app", "bin", "pi-env"))).mode & 0o777, 0o755);

		const skills = tarArchive([{ path: "pdf/SKILL.md", bytes: Buffer.from("# PDF\n"), executable: false }]);
		assert.equal(run(DOCKER_SKILLS_SCRIPT, ["owner-1", "v1"], skills).status, 0);
		assert.equal(await readFile(join(dir, "app", "skills", "pdf", "SKILL.md"), "utf8"), "# PDF\n");
		assert.equal(run(DOCKER_SETUP_SCRIPT, ["owner-1"]).stdout, `daemon ${sha}\nskills v1\n`);

		assert.equal(run(DOCKER_FOLDER_SCRIPT, ["owner-1", "7"]).status, 0);
		assert.equal((await stat(join(dir, "work", "7"))).mode & 0o777, 0o700);
		assert.equal(run(DOCKER_FOLDER_SCRIPT, ["owner-1", "../x"]).status, 64);
		// The folder of a number not given yet, which a database restored from a copy left behind.
		await mkdir(join(dir, "work", "9", "trip"), { recursive: true });
		await writeFile(join(dir, "work", "9", "trip", "plan.txt"), "a surprise\n");
		assert.equal(run(DOCKER_FOLDER_SCRIPT, ["owner-1", "9"]).status, 0);
		assert.deepEqual(await readdir(join(dir, "work", "9")), ["trip"], "a conversation without a mark keeps its files");
		assert.equal(run(DOCKER_FOLDER_SCRIPT, ["owner-2", "9", "empty"]).status, 3);
		assert.deepEqual(await readdir(join(dir, "work", "9")), ["trip"], "another database empties nothing");
		assert.equal(run(DOCKER_FOLDER_SCRIPT, ["owner-1", "9", "empty"]).status, 0);
		assert.deepEqual(await readdir(join(dir, "work", "9")), [], "a new one finds it empty");
		assert.equal((await stat(join(dir, "work", "9"))).mode & 0o777, 0o700);
		// Rootless Docker's maps: root to its user, then the 65,536 subordinate IDs /etc/subuid gives by default, from 1.
		await idMaps(dir, "         0       1000          1\n         1     100000      65536\n");
		const unmapped = run(DOCKER_FOLDER_SCRIPT, ["owner-1", "8"]);
		assert.equal(unmapped.status, 65, "a user outside the namespace is refused");
		assert.match(unmapped.stderr, /ID 100008 is outside .*uid_map/);
		await assert.rejects(stat(join(dir, "work", "8")));
		await idMaps(dir, "         0       1000          1\n         1     100000    1000000\n");
		assert.equal(run(DOCKER_FOLDER_SCRIPT, ["owner-1", "8"]).status, 0, "and one inside a million is not");
		assert.equal(run(DOCKER_SETUP_SCRIPT, ["owner-1", "7", "../app"]).status, 0);
		await assert.rejects(stat(join(dir, "work", "7")), "an erased conversation's folder goes");
		assert.ok((await stat(join(dir, "app"))).isDirectory(), "and nothing but conversations' folders");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("the database's owner ID is made once, and erased conversations wait in a list until they are removed", async () => {
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels(FAUX_MODELS).models, registry: createRegistry() },
		context,
	);
	try {
		const first = await sandboxState(harness, [], context);
		assert.match(first.owner, /^[0-9a-f-]{36}$/);
		assert.deepEqual(first.forget, []);

		const second = await sandboxState(harness, [id(7), id(3)], context);
		assert.equal(second.owner, first.owner);
		assert.deepEqual(second.forget, [3, 7]);
		assert.deepEqual((await sandboxState(harness, [id(7), id(12)], context)).forget, [3, 7, 12], "a start adds to it");

		await sandboxForgotten(harness, [id(3), id(7)], context);
		assert.deepEqual((await sandboxState(harness, [], context)).forget, [12]);
	} finally {
		await harness.close(context);
	}
});

test("the skills archive unpacks with tar: folders first, every file in place, executable where it was", async () => {
	const long = `${"deep/".repeat(30)}file.md`;
	const archive = tarArchive([
		{ path: "pdf/SKILL.md", bytes: Buffer.from("# PDF\n"), executable: false },
		{ path: "pdf/scripts/fill.py", bytes: Buffer.alloc(1300, "x"), executable: true },
		{ path: `pdf/${long}`, bytes: Buffer.from("deep\n"), executable: false },
		{ path: "xlsx/SKILL.md", bytes: Buffer.from("# XLSX\n"), executable: false },
	]);
	assert.equal(archive.length % 512, 0);
	const dir = await mkdtemp(join(tmpdir(), "mamilou-tar-"));
	try {
		const listed = spawnSync("tar", ["-t"], { input: archive, encoding: "utf8" });
		assert.equal(listed.status, 0, listed.stderr);
		assert.deepEqual(listed.stdout.split("\n").slice(0, 3), ["pdf/", "pdf/SKILL.md", "pdf/scripts/"]);
		const unpacked = spawnSync("tar", ["-x", "-C", dir], { input: archive, encoding: "utf8" });
		assert.equal(unpacked.status, 0, unpacked.stderr);
		assert.equal(await readFile(join(dir, "pdf", "SKILL.md"), "utf8"), "# PDF\n");
		assert.equal((await readFile(join(dir, "pdf", "scripts", "fill.py"))).length, 1300);
		assert.equal(await readFile(join(dir, "pdf", long), "utf8"), "deep\n", "a path past 100 bytes is split, not cut");
		assert.equal((await stat(join(dir, "pdf", "scripts", "fill.py"))).mode & 0o777, 0o755);
		assert.equal((await stat(join(dir, "xlsx", "SKILL.md"))).mode & 0o777, 0o644);
	} finally {
		await rm(dir, { recursive: true });
	}
	assert.ok(fitsArchive(`pdf/${long}`));
	assert.ok(!fitsArchive(`pdf/${"x".repeat(101)}.md`), "no name over 100 bytes");
	assert.ok(!fitsArchive(`pdf/${"a/".repeat(130)}x.md`), "no path over 255 bytes");
	assert.throws(
		() => tarArchive([{ path: `pdf/${"x".repeat(101)}`, bytes: Buffer.alloc(0), executable: false }]),
		/too long/,
	);
	assert.throws(() => tarArchive([{ path: "../escape", bytes: Buffer.alloc(0), executable: false }]), /relative path/);
	assert.throws(
		() => tarArchive([{ path: "/etc/passwd", bytes: Buffer.alloc(0), executable: false }]),
		/relative path/,
	);
});
