// The deployment's own Cliquet, through its embed API (Cliquet's website/docs/guides/self-hosting/embed.md): the app
// makes each person's account and mints their tokens there, makes the family's group and shares apps with it. Cliquet
// runs in embed mode beside the app, and takes CLIQUET_EMBED_TOKEN, which acts as anyone on it, so the token and the
// secrets it mints are never logged, and go nowhere but Cliquet's address.

import type { McpConnection } from "./mcp.ts";

/** How long one call may take: an app of a token that is starting answers 503 rather than wait. */
const CALL_TIMEOUT_MS = 15_000;

/**
 * The deployment's own Cliquet: its address and the secret its embed API takes (CLIQUET_URL and CLIQUET_EMBED_TOKEN),
 * and for the faux one (`dev-apps.ts`) how it is reached instead of the network: its embed API's `fetch`, and its
 * person's endpoint's connection with the headers given; and, for a test, the first wait before its tools, which could
 * not be listed at the start, are listed again (`connector-host.ts`).
 */
export type CliquetSetup = {
	url: string;
	embedToken: string;
	fetch?: typeof fetch;
	connect?(url: string, headers: Record<string, string>): Promise<McpConnection>;
	retryMs?: number;
};

/** An account, as the embed API answers it. */
export type CliquetPerson = { login: string; email: string; rights: string[] };

/**
 * A token, never its secret. `apps` is `null` for a token for everywhere and for one limited to a group, which `group`
 * names; a role is `null` in an app without roles. Times are ISO 8601, in UTC.
 */
export type CliquetToken = {
	id: string;
	name: string;
	apps: { app: string; role: string | null }[] | null;
	group: string | null;
	created_at: string;
	last_used_at: string | null;
	expires_at: string | null;
};

/** A group: its members, by login, and the apps shared with it, each as `owner/name`. */
export type CliquetGroup = {
	name: string;
	members: { login: string; since: string }[];
	apps: { app: string; owner: string; role: string | null }[];
};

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
 * The embed API's calls. Each rejects with a `CliquetError` when Cliquet answers with an error, and with fetch's own
 * error when Cliquet cannot be reached or takes longer than the timeout.
 */
export type CliquetEmbed = {
	/** Makes the person's account, or finds it, and sets its rights: `created` when it was made. */
	putPerson(
		login: string,
		body: { email: string; rights: string[] },
	): Promise<{ person: CliquetPerson; created: boolean }>;
	/** The account, or `undefined` when nobody has the login. */
	getPerson(login: string): Promise<CliquetPerson | undefined>;
	/**
	 * Deletes the account and everything it owns: its apps with their data, its tokens, its places in groups and the
	 * shares of its apps. Its login stays reserved for ever; its address is free again. Done too when no live account
	 * has the login, as when it was deleted already, so a second try after a lost answer succeeds.
	 */
	deletePerson(login: string): Promise<void>;
	/**
	 * Mints a token that acts as the person, for everywhere, or limited to a group or to apps, and replaces their token
	 * of the same name: `revoked` lists the tokens that went with it. `secret` is shown this once.
	 */
	mintToken(
		login: string,
		body: { name: string; group?: string; apps?: { app: string; role?: string }[]; days?: number },
	): Promise<{ secret: string; token: CliquetToken; revoked: { id: string; name: string }[] }>;
	/**
	 * Makes the group, or finds it, with exactly these members: `created` when it was made. Rejects with a 204
	 * `CliquetError` when Cliquet deleted the group instead, as it does with a group made in its console once nobody is
	 * left in it.
	 */
	putGroup(name: string, members: string[]): Promise<{ group: CliquetGroup; created: boolean }>;
	/** The group, or `undefined` when there is none of that name. */
	getGroup(name: string): Promise<CliquetGroup | undefined>;
	/** Adds the person to the group, already accepted, leaving the other members as they are. */
	putMember(group: string, login: string): Promise<CliquetGroup>;
	/** Takes the person out of the group, with the shares of their apps with it and their tokens limited to it. */
	deleteMember(group: string, login: string): Promise<void>;
	/** Shares the owner's published app with the group, under `role`, left out when the app has one role or none. */
	shareWithGroup(group: string, owner: string, app: string, role?: string): Promise<CliquetGroup>;
	/** Takes the owner's app back from the group, under every role, or under `role` alone. */
	unshareFromGroup(group: string, owner: string, app: string, role?: string): Promise<void>;
};

type Call = { method: "GET" | "PUT" | "POST" | "DELETE"; path: string[]; body?: unknown; query?: string };

/** A client of the embed API of the Cliquet at `url`, which sends `token` as its bearer. */
export function cliquetEmbed(options: { url: string; token: string; fetch?: typeof fetch }): CliquetEmbed {
	const base = options.url.replace(/\/+$/, "");
	const send = options.fetch ?? fetch;

	/** The answer's status and JSON, which is `undefined` when it has no body. */
	async function call<T>(request: Call): Promise<{ status: number; body: T }> {
		const path = request.path.map(encodeURIComponent).join("/");
		const response = await send(`${base}/embed/${path}${request.query ?? ""}`, {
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
			throw new CliquetError(response.status, await errorOf(response));
		}
		const text = await response.text();
		return { status: response.status, body: (text === "" ? undefined : JSON.parse(text)) as T };
	}

	/** What a call answers, or `undefined` when there is nothing of that name. */
	async function find<T>(request: Call): Promise<T | undefined> {
		try {
			return (await call<T>(request)).body;
		} catch (error) {
			if (error instanceof CliquetError && error.status === 404) {
				return undefined;
			}
			throw error;
		}
	}

	return {
		async putPerson(login, body) {
			const { status, body: person } = await call<CliquetPerson>({
				method: "PUT",
				path: ["people", login],
				body: { email: body.email, rights: body.rights },
			});
			return { person, created: status === 201 };
		},
		async getPerson(login) {
			return await find<CliquetPerson>({ method: "GET", path: ["people", login] });
		},
		async deletePerson(login) {
			await find({ method: "DELETE", path: ["people", login] });
		},
		async mintToken(login, body) {
			const { body: made } = await call<CliquetToken & { token: string; revoked: { id: string; name: string }[] }>({
				method: "POST",
				path: ["people", login, "tokens"],
				body,
			});
			const { token: secret, revoked, ...token } = made;
			return { secret, token, revoked };
		},
		async putGroup(name, members) {
			const { status, body: group } = await call<CliquetGroup | undefined>({
				method: "PUT",
				path: ["groups", name],
				body: { members },
			});
			if (group === undefined) {
				throw new CliquetError(status, `Cliquet deleted the group ${name}, as nobody is left in it`);
			}
			return { group, created: status === 201 };
		},
		async getGroup(name) {
			return await find<CliquetGroup>({ method: "GET", path: ["groups", name] });
		},
		async putMember(group, login) {
			return (await call<CliquetGroup>({ method: "PUT", path: ["groups", group, "members", login] })).body;
		},
		async deleteMember(group, login) {
			await call({ method: "DELETE", path: ["groups", group, "members", login] });
		},
		async shareWithGroup(group, owner, app, role) {
			// Cliquet reads a JSON body even with no role.
			const body = role === undefined ? {} : { role };
			return (await call<CliquetGroup>({ method: "PUT", path: ["groups", group, "apps", owner, app], body })).body;
		},
		async unshareFromGroup(group, owner, app, role) {
			const query = role === undefined ? "" : `?${new URLSearchParams({ role })}`;
			await call({ method: "DELETE", path: ["groups", group, "apps", owner, app], query });
		},
	};
}

/** Cliquet's `error` text, or the status when its answer has none, as from a proxy in front. */
async function errorOf(response: Response): Promise<string> {
	const text = await response.text().catch(() => "");
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed === "object" && parsed !== null && "error" in parsed && typeof parsed.error === "string") {
			return parsed.error;
		}
	} catch {
		// Not JSON: the status says enough.
	}
	return `Cliquet answered ${response.status}`;
}
