// Public https hosts answered on this machine, for what `publicFetch` sends: while it runs, `node:https`'s agent opens
// each connection to a local plain-HTTP server instead of the host, so the request is written and its answer read as
// for a public host, its TLS and the lookup of the host's name aside. Nothing reaches the network.
import { once } from "node:events";
import { createServer } from "node:http";
import https from "node:https";
import { type AddressInfo, connect, type Socket } from "node:net";
import { mock } from "node:test";

/** A request as it reached its host: how it was sent, and its body as text, if it had one. */
export type Sent = { method: string; headers: Headers; body?: string };

/**
 * Answers each request with what host `url.host` answers to `sent`: a response, or the bytes themselves, for an answer
 * no `Response` can hold.
 */
export type Serve = (url: URL, sent: Sent) => Promise<Response> | Response | string;

/** Runs `use` while every https request is answered by `serve` on this machine. */
export async function overLoopback<T>(serve: Serve, use: () => Promise<T>): Promise<T> {
	const server = createServer(async (incoming, outgoing) => {
		try {
			const chunks: Buffer[] = [];
			for await (const chunk of incoming) {
				chunks.push(chunk as Buffer);
			}
			const headers = new Headers();
			for (const [name, values] of Object.entries(incoming.headersDistinct)) {
				for (const value of values ?? []) {
					headers.append(name, value);
				}
			}
			const body = Buffer.concat(chunks).toString();
			const answer = await serve(new URL(incoming.url ?? "/", `https://${incoming.headers.host}`), {
				method: incoming.method ?? "GET",
				headers,
				...(body === "" ? {} : { body }),
			});
			if (typeof answer === "string") {
				incoming.socket.end(answer);
				return;
			}
			outgoing.writeHead(answer.status, Object.fromEntries(answer.headers));
			outgoing.end(Buffer.from(await answer.arrayBuffer()));
		} catch (error) {
			outgoing.writeHead(500);
			outgoing.end(String(error));
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	const sockets: Socket[] = [];
	const opening = mock.method(https.globalAgent, "createConnection", () => {
		const socket = connect(port, "127.0.0.1");
		sockets.push(socket);
		return socket;
	});
	try {
		return await use();
	} finally {
		opening.mock.restore();
		// The agent keeps an idle connection for the next request to its host: none outlives this server.
		const closing = sockets.filter((socket) => !socket.closed).map((socket) => once(socket.destroy(), "close"));
		await Promise.all(closing);
		server.closeAllConnections();
		await new Promise((closed) => server.close(closed));
	}
}
