// Docker's Engine API as the local sandbox calls it (`docker.ts`), against a fake Engine on a unix socket
// (`fake-docker.ts`): a container's streams through the attach connection, its end, and Docker's errors.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { type ContainerConfig, DockerEngine, demuxer } from "../src/extensions/sandbox/docker.ts";
import { fakeDocker, frame, type Program } from "./fake-docker.ts";

const config: ContainerConfig = {
	Image: "mamilou-sandbox:test",
	Entrypoint: ["upper"],
	Cmd: [],
	User: "100001:100001",
	WorkingDir: "/work/1",
	Env: [],
	Labels: { "mamilou.sandbox": "1" },
	HostConfig: { NetworkMode: "none" },
};

/** Prints what it reads in capitals, says so on stderr, and exits 7 once its stdin ends. */
const upper: Program = (_container, io) => {
	io.stdin.on("data", (chunk: Buffer) => io.stdout(chunk.toString().toUpperCase()));
	io.stdin.on("end", () => {
		io.stderr("stdin ended\n");
		io.exit(7);
	});
	return undefined;
};

async function text(stream: NodeJS.ReadableStream): Promise<string> {
	let all = "";
	for await (const chunk of stream) {
		all += chunk.toString();
	}
	return all;
}

test("Docker's multiplexed stream is split into stdout and stderr wherever its chunks are cut", () => {
	const stream = Buffer.concat([
		frame(1, "out-1 "),
		frame(2, "err-1 "),
		frame(1, ""),
		frame(1, "out-2"),
		frame(2, "é"),
	]);
	const read = (chunks: Buffer[]) => {
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		const split = demuxer((which, bytes) => (which === 2 ? err : out).push(Buffer.from(bytes)));
		for (const chunk of chunks) {
			split(chunk);
		}
		return [Buffer.concat(out).toString(), Buffer.concat(err).toString()];
	};
	for (let cut = 0; cut <= stream.length; cut++) {
		assert.deepEqual(
			read([stream.subarray(0, cut), stream.subarray(cut)]),
			["out-1 out-2", "err-1 é"],
			`cut at ${cut}`,
		);
	}
	const bytes = [...stream].map((byte) => Buffer.from([byte]));
	assert.deepEqual(read(bytes), ["out-1 out-2", "err-1 é"], "one byte at a time");
});

test("a container gets what is written to its stdin, its output comes split, and its exit code once it is gone", async () => {
	const docker = await fakeDocker({ program: () => upper });
	docker.state.chunkSize = 1;
	try {
		const engine = new DockerEngine(docker.socket);
		const container = await engine.spawn("mamilou-test-1", config);
		const [stdout, stderr] = await Promise.all([
			text(container.stdout),
			text(container.stderr),
			new Promise<void>((resolve) => container.stdin.end("hello", () => resolve())),
		]);
		assert.equal(stdout, "HELLO");
		assert.equal(stderr, "stdin ended\n");
		assert.equal(await container.exited, 7);

		const [created] = docker.containers.values();
		assert.equal(created?.name, "mamilou-test-1");
		assert.equal(created?.removed, true, "removed once it exited");
		assert.equal(created?.removedByForce, false);
		assert.equal(created?.config.OpenStdin, true);
		assert.equal(created?.config.StdinOnce, true, "its stdin closes when the app ends it");
		assert.deepEqual(created?.config.HostConfig, { NetworkMode: "none", AutoRemove: true });
		const order = docker.calls.map((call) => `${call.method} ${call.path.replace(created?.id ?? "", "<id>")}`);
		assert.deepEqual(order.slice(0, 4), [
			"POST /containers/create",
			"POST /containers/<id>/attach",
			"POST /containers/<id>/wait",
			"POST /containers/<id>/start",
		]);
		assert.deepEqual([...new Set(docker.calls.map((call) => call.version))], ["1.45"]);
	} finally {
		await docker.close();
	}
});

test("removing a container stops it at once, and one already gone is no error", async () => {
	const docker = await fakeDocker({ program: () => upper });
	try {
		const engine = new DockerEngine(docker.socket);
		const container = await engine.spawn(undefined, config);
		await engine.remove(container.id);
		assert.equal(await container.exited, 137);
		await engine.remove(container.id);
		await engine.remove("never-was");
	} finally {
		await docker.close();
	}
});

test("a container whose connections to Docker are cut ends with no exit code, and nothing is left unhandled", async () => {
	const docker = await fakeDocker({ program: () => upper });
	const unhandled: unknown[] = [];
	const onUnhandled = (reason: unknown) => unhandled.push(reason);
	process.on("unhandledRejection", onUnhandled);
	try {
		const engine = new DockerEngine(docker.socket);
		const container = await engine.spawn(undefined, config);
		docker.drop(container.id);
		assert.equal(await container.exited, null);
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(unhandled, []);
	} finally {
		process.off("unhandledRejection", onUnhandled);
		await docker.close();
	}
});

test("Docker older than Engine 26, Podman, and a socket that is not there, fail with what to do", async () => {
	const docker = await fakeDocker({ program: () => upper });
	try {
		const engine = new DockerEngine(docker.socket);
		docker.state.speaks = "1.44";
		await assert.rejects(
			engine.imageArch("mamilou-sandbox:latest"),
			/the sandbox needs Docker Engine 26 or later \(API 1\.45\), and this one speaks API 1\.44/,
		);
		// It takes the call all the same, and would mount every conversation's folder in each container.
		docker.state.speaks = "1.41";
		docker.state.podman = true;
		const refused =
			/the sandbox needs Docker Engine 26 or later \(API 1\.45\): Podman, which speaks API 1\.41, does not work/;
		await assert.rejects(engine.imageArch("mamilou-sandbox:latest"), refused);
		docker.state.missingImage = true;
		await assert.rejects(engine.imageArch("mamilou-sandbox:latest"), refused, "whatever it answers");
		docker.state.missingImage = false;
		for (const speaks of ["1.45", "1.100", "2.0"]) {
			docker.state.speaks = speaks;
			assert.equal(await engine.imageArch("mamilou-sandbox:latest"), "amd64", speaks);
		}
		await assert.rejects(
			new DockerEngine(join(docker.socket, "..", "missing.sock")).imageArch("mamilou-sandbox:latest"),
			/no Docker socket at .*missing\.sock: is Docker running, and DOCKER_SOCKET its socket\?/,
		);
	} finally {
		await docker.close();
	}
});
