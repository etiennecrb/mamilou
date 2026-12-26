// The addresses the owner types for a connector (`catalog.ts`): requests to them leave from inside the deployment's
// private network, so only a public https host is taken. The check is made twice: once on the address as typed, to
// say what is wrong with it, and again at every connection, on each address the name resolves to, so a name that
// later resolves to a private address reaches nothing. A redirect is never followed: it would take the key along.

import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import type { IncomingMessage } from "node:http";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";

/** Longest address taken. */
export const ADDRESS_MAX = 2_000;

/** The IPv4 ranges that are not the public internet: private, loopback, link-local, shared, reserved, multicast. */
const PRIVATE_V4 = new BlockList();
for (const [network, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["169.254.0.0", 16],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.88.99.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
] as const) {
	PRIVATE_V4.addSubnet(network, prefix, "ipv4");
}

/**
 * The IPv6 addresses that are the public internet: global unicast only, without the documentation range or the ones
 * that carry an IPv4 address inside (6to4, Teredo and the other protocol assignments), which could be a private one.
 */
const PUBLIC_V6 = new BlockList();
PUBLIC_V6.addSubnet("2000::", 3, "ipv6");
const NOT_PUBLIC_V6 = new BlockList();
NOT_PUBLIC_V6.addSubnet("2001::", 23, "ipv6");
NOT_PUBLIC_V6.addSubnet("2001:db8::", 32, "ipv6");
NOT_PUBLIC_V6.addSubnet("2002::", 16, "ipv6");

/** Whether `ip` is an address of the public internet. Anything else, a name or nonsense among them, is not. */
export function isPublicIp(ip: string): boolean {
	const family = isIP(ip);
	if (family === 4) {
		return !PRIVATE_V4.check(ip, "ipv4");
	}
	if (family === 6) {
		// An IPv4 address written as IPv6 (`::ffff:10.0.0.1`) is that IPv4 address.
		const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
		if (mapped !== undefined) {
			return isPublicIp(mapped);
		}
		return PUBLIC_V6.check(ip, "ipv6") && !NOT_PUBLIC_V6.check(ip, "ipv6");
	}
	return false;
}

/** Why an address is refused, as the owner's page says it. */
export type AddressProblem = "notAddress" | "notHttps" | "notPublic";

/**
 * Address `text` as a connector takes it, without its fragment, or why it cannot be one: an https address with no
 * user name or password, whose host is a public name or a public IP address. A name is checked again, resolved, at
 * every connection (`publicFetch`).
 */
export function publicAddress(text: string): URL | AddressProblem {
	const trimmed = text.trim();
	if (trimmed.length > ADDRESS_MAX || !URL.canParse(trimmed)) {
		return "notAddress";
	}
	const url = new URL(trimmed);
	if (url.protocol !== "https:") {
		return "notHttps";
	}
	if (url.username !== "" || url.password !== "") {
		return "notAddress";
	}
	url.hash = "";
	const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
	if (isIP(host) !== 0) {
		return isPublicIp(host) ? url : "notPublic";
	}
	// A name with no dot, or under a suffix that only a private network answers, is never a public host.
	const local = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".corp", ".intranet", ".private"];
	if (!host.includes(".") || host === "localhost" || local.some((suffix) => host.endsWith(suffix))) {
		return "notPublic";
	}
	return url;
}

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** `dns.lookup` that fails unless every address the name resolves to is public, so no connection reaches the others. */
function publicLookup(hostname: string, options: LookupOptions, callback: LookupCallback): void {
	dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
		if (error !== null) {
			callback(error, []);
			return;
		}
		const refused = addresses.find((address) => !isPublicIp(address.address));
		if (refused !== undefined || addresses.length === 0) {
			callback(Object.assign(new Error(`${hostname} is not a public host`), { code: "ENOTPUBLIC" }), []);
			return;
		}
		if (options.all === true) {
			callback(null, addresses);
			return;
		}
		const [first] = addresses;
		callback(null, first?.address ?? "", first?.family);
	});
}

/**
 * A request's body as bytes, from the forms the MCP transport and its sign-ins send: none, text, bytes, or a form, as
 * a sign-in's token request is, which goes as its text under the content type its caller set.
 */
function bodyOf(body: RequestInit["body"]): string | Uint8Array | undefined {
	if (body === undefined || body === null) {
		return undefined;
	}
	if (typeof body === "string" || body instanceof Uint8Array) {
		return body;
	}
	if (body instanceof URLSearchParams) {
		return body.toString();
	}
	throw new TypeError("publicFetch sends only text, bytes or a form");
}

/**
 * `incoming`, the answer to a request of `method`, as `fetch` gives one. Throws a TypeError for a redirect, and for
 * what no `Response` holds: a status outside 200 to 599, or a reason that is no header's text.
 */
function answerOf(incoming: IncomingMessage, method: string | undefined): Response {
	const status = incoming.statusCode ?? 0;
	if (status >= 300 && status < 400) {
		throw new TypeError(`redirect refused (${status})`);
	}
	const headers = new Headers();
	for (const [name, value] of Object.entries(incoming.headers)) {
		for (const item of Array.isArray(value) ? value : [value]) {
			if (item !== undefined) {
				headers.append(name, item);
			}
		}
	}
	const empty = status === 204 || status === 205 || method === "HEAD";
	const body = empty ? null : (Readable.toWeb(incoming) as ReadableStream<Uint8Array>);
	if (empty) {
		incoming.resume();
	}
	try {
		return new Response(body, { status, statusText: incoming.statusMessage ?? "", headers });
	} catch (error) {
		throw new TypeError(`unreadable answer (${status})`, { cause: error });
	}
}

/**
 * `fetch` for the connectors' servers: https to a public address only, checked on every address the host resolves to
 * when the connection opens, and a redirect is a failure, never followed. It speaks only what the MCP transport and its
 * sign-ins need: a method, headers, a body of text, bytes or a form, an abort signal, and a streamed answer.
 */
export function publicFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
	const url = typeof input === "string" ? publicAddress(input) : publicAddress(input.href);
	if (typeof url === "string") {
		return Promise.reject(new TypeError(`refused address (${url})`));
	}
	const body = bodyOf(init.body);
	const headers = Object.fromEntries(new Headers(init.headers).entries());
	return new Promise((resolve, reject) => {
		const outgoing = request(
			url,
			{
				method: init.method ?? "GET",
				headers,
				lookup: publicLookup,
				...(init.signal === null || init.signal === undefined ? {} : { signal: init.signal }),
			},
			(incoming) => {
				// What is thrown here would reach no caller: it would end the process.
				try {
					resolve(answerOf(incoming, init.method));
				} catch (error) {
					incoming.destroy();
					reject(error);
				}
			},
		);
		// `fetch` reports network failures as a TypeError, which the transport tells from the server's own errors.
		outgoing.on("error", (error) => reject(Object.assign(new TypeError(error.message), { cause: error })));
		outgoing.end(body);
	});
}
