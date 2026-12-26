// The deployment's own Cliquet, through its embed API (Cliquet's website/docs/guides/self-hosting/embed.md): the app
// makes each person's account and mints their tokens there, makes the family's group and shares apps with it, and moves
// an app to another account. Cliquet runs in embed mode beside the app, and takes CLIQUET_EMBED_TOKEN, which acts as
// anyone on it, so the token and the secrets it mints are never logged, and go nowhere but Cliquet's address.

import type { McpConnection } from "../../shared/mcp-connection.ts";

/** How long one call may take: an app of a token that is starting answers 503 rather than wait. */
const CALL_TIMEOUT_MS = 15_000;

/**
 * The deployment's own Cliquet: its address and the secret its embed API takes (CLIQUET_URL and CLIQUET_EMBED_TOKEN),
 * and for the faux one (`dev-apps.ts`) how it is reached instead of the network: its embed API's `fetch`, and its
 * person's endpoint's connection with the headers given; and, for a test, the first wait before its tools, which could
 * not be listed at the start, are listed again (`apps-listing.ts`).
 */
export type CliquetSetup = {
	url: string;
	embedToken: string;
	fetch?: typeof fetch;
	connect?(url: string, headers: Record<string, string>): Promise<McpConnection>;
	retryMs?: number;
};

/** An account, as the embed API answers it. */
type CliquetPerson = { login: string; email: string; rights: string[] };

/** A group: its members, by login, and the apps shared with it, each as `owner/name`. */
export type CliquetGroup = {
	name: string;
	members: { login: string; since: string }[];
	apps: { app: string; owner: string; role: string | null }[];
};

/** What Cliquet answers at a path it does not have. */
const NO_ROUTE = /^There is nothing at /;

/** Whether `error` is Cliquet's saying it has no such call, as a version from before it does. */
export function isNoCall(error: unknown): boolean {
	return error instanceof CliquetError && error.status === 404 && NO_ROUTE.test(error.message);
}

/** Cliquet answered with an error: its status, and its `error` text as the message. */
export class CliquetError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.name = "CliquetError";
		this.status = status;
	}
}

/**
 * What the app asks of the embed API. Each call rejects with a `CliquetError` when Cliquet answers with an error; with
 * a plain error when the answer has none of its words, as a proxy's in front while Cliquet restarts; and with fetch's
 * own error when Cliquet cannot be reached or takes longer than the timeout.
 */
export type CliquetEmbed = {
	/** Makes the person's account, or finds it, and sets its rights. */
	putPerson(login: string, body: { email: string; rights: string[] }): Promise<void>;
	/** The account, or `undefined` when nobody has the login. */
	getPerson(login: string): Promise<CliquetPerson | undefined>;
	/**
	 * Deletes the account and everything it owns: its apps with their data, its tokens, its places in groups and the
	 * shares of its apps. Its login stays reserved for ever; its address is free again. Done too when no live account
	 * has the login, as when it was deleted already, so a second try after a lost answer succeeds.
	 */
	deletePerson(login: string): Promise<void>;
	/**
	 * Mints a token that acts as the person, for everywhere or limited to a group, in place of their token of the same
	 * name, and gives its secret, which Cliquet shows this once.
	 */
	mintToken(login: string, body: { name: string; group?: string }): Promise<string>;
	/**
	 * Makes the group, or finds it, with exactly these members. Rejects with a 204 `CliquetError` when Cliquet deleted
	 * the group instead, as it does with a group made in its console once nobody is left in it.
	 */
	putGroup(name: string, members: string[]): Promise<void>;
	/** The group, or `undefined` when there is none of that name. */
	getGroup(name: string): Promise<CliquetGroup | undefined>;
	/** Adds the person to the group, already accepted, leaving the other members as they are. */
	putMember(group: string, login: string): Promise<void>;
	/** Shares the owner's published app with the group, under `role`, left out when the app has one role or none. */
	shareWithGroup(group: string, owner: string, app: string, role?: string): Promise<void>;
	/** Takes the owner's app back from the group, under every role. */
	unshareFromGroup(group: string, owner: string, app: string): Promise<void>;
	/**
	 * Moves the owner's published app to the account `to`, named `name` there, with its data, its history and its shares
	 * with the groups `to` is in. It may take longer than the timeout and still be done. Rejects with a 404 for an app
	 * the owner has no more, as when it is sent again after one that was done, and on a Cliquet older than the call.
	 */
	moveApp(owner: string, app: string, to: string, name: string): Promise<void>;
};

type Call = { method: "GET" | "PUT" | "POST" | "DELETE"; path: string[]; body?: unknown };

/** A client of the embed API of the Cliquet at `url`, which sends `token` as its bearer. */
export function cliquetEmbed(options: { url: string; token: string; fetch?: typeof fetch }): CliquetEmbed {
	const base = options.url.replace(/\/+$/, "");
	const send = options.fetch ?? fetch;

	/** The answer's JSON, `undefined` when it has no body. */
	async function call<T = unknown>(request: Call): Promise<T> {
		const path = request.path.map(encodeURIComponent).join("/");
		const response = await send(`${base}/embed/${path}`, {
			method: request.method,
			headers: {
				Authorization: `Bearer ${options.token}`,
				...(request.body === undefined ? {} : { "Content-Type": "application/json" }),
			},
			body: request.body === undefined ? undefined : JSON.stringify(request.body),
			// A redirect would be some other server's answer: never follow one with the token.
			redirect: "error",
			signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
		});
		if (!response.ok) {
			throw await errorOf(response);
		}
		const text = await response.text();
		return (text === "" ? undefined : JSON.parse(text)) as T;
	}

	/** What a call answers; `undefined` when Cliquet says it has nothing of that name, not that it has no such call. */
	async function find<T>(request: Call): Promise<T | undefined> {
		try {
			return await call<T>(request);
		} catch (error) {
			if (error instanceof CliquetError && error.status === 404 && !isNoCall(error)) {
				return undefined;
			}
			throw error;
		}
	}

	return {
		async putPerson(login, { email, rights }) {
			await call({ method: "PUT", path: ["people", login], body: { email, rights } });
		},
		async getPerson(login) {
			return await find<CliquetPerson>({ method: "GET", path: ["people", login] });
		},
		async deletePerson(login) {
			await find({ method: "DELETE", path: ["people", login] });
		},
		async mintToken(login, body) {
			return (await call<{ token: string }>({ method: "POST", path: ["people", login, "tokens"], body })).token;
		},
		async putGroup(name, members) {
			const group = await call({ method: "PUT", path: ["groups", name], body: { members } });
			if (group === undefined) {
				throw new CliquetError(204, `Cliquet deleted the group ${name}, as nobody is left in it`);
			}
		},
		async getGroup(name) {
			return await find<CliquetGroup>({ method: "GET", path: ["groups", name] });
		},
		async putMember(group, login) {
			await call({ method: "PUT", path: ["groups", group, "members", login] });
		},
		async shareWithGroup(group, owner, app, role) {
			// Cliquet reads a JSON body even with no role.
			const body = role === undefined ? {} : { role };
			await call({ method: "PUT", path: ["groups", group, "apps", owner, app], body });
		},
		async unshareFromGroup(group, owner, app) {
			await call({ method: "DELETE", path: ["groups", group, "apps", owner, app] });
		},
		async moveApp(owner, app, to, name) {
			await call({ method: "POST", path: ["apps", owner, app, "move"], body: { owner: to, name } });
		},
	};
}

/** Cliquet's error, or a plain one when the answer has no `error` text: only Cliquet says what it has or refuses. */
async function errorOf(response: Response): Promise<Error> {
	const text = await response.text().catch(() => "");
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed === "object" && parsed !== null && "error" in parsed && typeof parsed.error === "string") {
			return new CliquetError(response.status, parsed.error);
		}
	} catch {
		// Not JSON: the status says enough.
	}
	return new Error(`Cliquet answered ${response.status}`);
}
