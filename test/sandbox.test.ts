// The sandbox: one Sprite set up once per process, a directory and a user per conversation, and the launcher that
// starts each conversation's daemon. A fake Sprite stands in for the Sprites API; the real-Sprite checks are
// `scripts/sprite.sh check`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type ConversationId, createRegistry, Harness } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { APIError, ExecError, type Sprite } from "@fly/sprites";
import { buildModels } from "../src/agent/models.ts";
import { conversationDir, fitsArchive, sandboxForgotten, sandboxState, tarArchive } from "../src/agent/sandbox.ts";
import {
	ENTER_SCRIPT,
	launchCommand,
	openSpriteSandbox,
	SETUP_SCRIPT,
	SKILLS_SCRIPT,
	type SpriteSandboxOptions,
} from "../src/agent/sandbox-sprite.ts";

const context = BACKGROUND_CONTEXT;
const DAEMON = "/home/sprite/.pi/env/pi-env-0123456789abcdef";
const id = (value: number) => value as ConversationId;

/**
 * A Sprite that records what the app asks of it. `setupExit` and `uploadExit` are what the root setup script and the
 * skills' install exit with; `installed` is the skills' version the Sprite has, which the setup prints and an upload
 * sets.
 */
function fakeSprite() {
	const state = {
		setupExit: 0,
		uploadExit: 0,
		installed: "",
		execs: [] as string[][],
		uploads: [] as { args: string[]; input: Buffer | undefined }[],
		spawns: [] as string[][],
		policies: [] as unknown[],
	};
	const sprite = {
		name: "mamilou-test",
		async execFile(file: string, args: string[]) {
			state.execs.push([file, ...args]);
			if (state.setupExit !== 0) {
				throw new ExecError("Command failed", { stdout: "", stderr: "refused\n", exitCode: state.setupExit });
			}
			return { stdout: `${state.installed}\n`, stderr: "", exitCode: 0 };
		},
		async execFileHTTP(file: string, args: string[], options: { input?: Buffer }) {
			state.uploads.push({ args: [file, ...args], input: options.input });
			if (state.uploadExit !== 0) {
				throw new ExecError("Command failed", { stdout: "", stderr: "refused\n", exitCode: state.uploadExit });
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
			queueMicrotask(() => command.emit("error", new Error("no daemon in tests")));
			return command;
		},
	};
	return { sprite: sprite as unknown as Sprite, state };
}

/**
 * A sandbox on the fake Sprite. `getSprite` replaces the API's lookup, to make the Sprite missing or the API fail;
 * `erased` is what the thread purge left to remove.
 */
function sandboxWith(
	sprite: Sprite,
	getSprite?: () => Promise<Sprite>,
	erased: Pick<SpriteSandboxOptions, "forget" | "onForgotten"> = {},
) {
	const calls = { get: 0, create: 0 };
	const sandbox = openSpriteSandbox({
		token: "test-token",
		name: "mamilou-test",
		owner: "owner-1",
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
		...erased,
	});
	return { sandbox, calls };
}

const target = (conversation: number) => ({ conversationId: id(conversation), read: {} as never });

/** An environment's first operation: it sets the Sprite up and starts the daemon, which the fake never runs. */
async function operate(env: ExecutionEnv): Promise<string> {
	try {
		const result = await env.exec("true", undefined, context);
		return result.ok ? "ran" : result.error.message;
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

test("a conversation's directory comes from its ID, and anything else is refused", () => {
	assert.equal(conversationDir(id(7)), "/work/7");
	for (const bad of [-1, 1.5, Number.NaN]) {
		assert.throws(() => conversationDir(id(bad)), /not a conversation id/);
	}
});

test("a conversation's daemon is started by the launcher, through sudo, with its ID", () => {
	assert.deepEqual(launchCommand(id(7), DAEMON, "sync-token"), [
		"sudo",
		["-n", "/opt/mamilou/bin/enter", "7", DAEMON, "serve", "--token", "sync-token"],
	]);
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

test("building a conversation's environment calls nothing, so model turns and other tools never wait on the Sprite", () => {
	const { sprite, state } = fakeSprite();
	const { sandbox, calls } = sandboxWith(sprite);
	const one = sandbox.env(target(1));
	const two = sandbox.env(target(2));

	assert.equal(sandbox.env(target(1)), one, "a conversation keeps its environment");
	assert.equal(one.cwd, "/work/1");
	assert.equal(two.cwd, "/work/2");
	assert.deepEqual([calls.get, state.execs.length, state.policies.length, state.spawns.length], [0, 0, 0, 0]);
	sandbox.close();
});

test("the first operation sets the Sprite up once, with egress denied, then starts each conversation's daemon", async () => {
	const { sprite, state } = fakeSprite();
	const { sandbox } = sandboxWith(sprite);
	await Promise.all([operate(sandbox.env(target(1))), operate(sandbox.env(target(2)))]);

	assert.equal(state.execs.length, 1, "one setup for every conversation");
	assert.deepEqual(state.execs[0]?.slice(0, 4), ["sudo", "-n", "bash", "-c"]);
	assert.equal(state.execs[0]?.at(-1), "owner-1", "the setup checks this database's owner ID");
	assert.equal(state.uploads.length, 1, "the skills are sent once, since the Sprite had none");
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

test("a Sprite that belongs to another database fails the operation, and the next operation tries again", async () => {
	const { sprite, state } = fakeSprite();
	const { sandbox } = sandboxWith(sprite);
	const env = sandbox.env(target(1));
	state.setupExit = 3;
	assert.match(await operate(env), /belongs to another Mamilou database/);
	state.setupExit = 1;
	assert.match(await operate(env), /setting up Sprite mamilou-test failed \(exit 1\): refused/);
	assert.equal(state.spawns.length, 0, "no daemon starts in a Sprite that is not set up");
	state.setupExit = 0;
	await operate(env);
	assert.equal(state.execs.length, 3);
	assert.equal(state.spawns.length, 1);
	sandbox.close();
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

test("erased conversations are removed by the setup, before any daemon starts, then dropped from the list", async () => {
	const { sprite, state } = fakeSprite();
	const dropped: (readonly ConversationId[])[] = [];
	const { sandbox } = sandboxWith(sprite, undefined, {
		forget: [id(1), id(9)],
		onForgotten: (removed) => dropped.push(removed),
	});
	await operate(sandbox.env(target(1)));

	assert.deepEqual(state.execs[0]?.slice(-3), ["owner-1", "1", "9"], "the IDs follow the owner ID");
	assert.deepEqual(dropped, [[1, 9]]);
	assert.equal(state.spawns.length, 1, "conversation 1's new daemon started only after its old directory was removed");
	sandbox.close();
});

test("at startup the removal runs without a daemon, and a Sprite out of reach keeps the list for the next try", async () => {
	const { sprite, state } = fakeSprite();
	const dropped: (readonly ConversationId[])[] = [];
	const { sandbox } = sandboxWith(sprite, undefined, {
		forget: [id(4)],
		onForgotten: (removed) => dropped.push(removed),
	});
	state.setupExit = 255;
	await assert.rejects(sandbox.prepare(), /setting up Sprite mamilou-test failed/);
	assert.deepEqual(dropped, [], "nothing is dropped from the list while the directories may still be there");

	state.setupExit = 0;
	await sandbox.prepare();
	assert.deepEqual(dropped, [[4]]);
	assert.equal(state.spawns.length, 0, "no daemon was started");
	sandbox.close();
});

test("the database's owner ID is made once, and erased conversations wait in a list until they are removed", async () => {
	const harness = await Harness.open(
		new MemoryStorage(),
		{ models: buildModels().models, registry: createRegistry() },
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

/** A sandbox on a fresh fake Sprite that holds the skills version `installed`, set up once. */
async function setUpWith(skills: SpriteSandboxOptions["skills"], installed: string, uploadExit = 0) {
	const { sprite, state } = fakeSprite();
	state.installed = installed;
	state.uploadExit = uploadExit;
	const sandbox = openSpriteSandbox({
		token: "test-token",
		name: "mamilou-test",
		owner: "owner-1",
		skills,
		client: { sprite: () => sprite, getSprite: async () => sprite, createSprite: async () => sprite },
		deploy: async () => DAEMON,
	});
	try {
		await sandbox.prepare();
		return { uploads: state.uploads, error: undefined };
	} catch (error) {
		return { uploads: state.uploads, error: error as Error };
	} finally {
		sandbox.close();
	}
}

test("the skills go to the Sprite as an archive on stdin, only when it does not have this version", async () => {
	const skills = [
		{ path: "pdf/SKILL.md", bytes: Buffer.from("---\nname: pdf\n---\n"), executable: false },
		{ path: "pdf/scripts/fill.py", bytes: Buffer.from("print(1)\n"), executable: true },
	];
	const first = await setUpWith(skills, "");
	assert.equal(first.uploads.length, 1);
	assert.deepEqual(first.uploads[0]?.input, tarArchive(skills));
	assert.deepEqual(first.uploads[0]?.args.slice(0, 4), ["sudo", "-n", "bash", "-c"]);
	assert.equal(first.uploads[0]?.args.at(-2), "owner-1", "the install checks the owner too");
	const version = first.uploads[0]?.args.at(-1) ?? "";
	assert.match(version, /^[0-9a-f]{16}$/);

	const again = await setUpWith(skills, version);
	assert.deepEqual(again.uploads, [], "the same skills make the same version, which is not sent twice");

	const changed = await setUpWith([{ ...skills[0], bytes: Buffer.from("changed") } as (typeof skills)[0]], version);
	assert.equal(changed.uploads.length, 1);
	assert.notEqual(changed.uploads[0]?.args.at(-1), version);
});

test("a skills install refused by another database's Sprite fails the operation with the same message", async () => {
	const { error } = await setUpWith([], "", 3);
	assert.match(error?.message ?? "", /belongs to another Mamilou database/);
	const other = await setUpWith([], "", 1);
	assert.match(other.error?.message ?? "", /installing the skills in Sprite mamilou-test failed \(exit 1\): refused/);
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
