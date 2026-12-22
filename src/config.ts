// The configuration: every setting read from the environment, here alone, once, as the process starts. One that is
// wrong stops the start with its name.

import { BlockList, isIP } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const env = process.env;

/** The app's own folder: this file sits one level below it, in `src/` or in `dist/`. */
const appDir = fileURLToPath(new URL("..", import.meta.url));

/**
 * Where a single local instance keeps its state. A relative DATA_DIR is read from the current directory, like any
 * path given on a command line; the default is the app's own `data/`, whichever directory it is started from.
 */
const dataDir = resolve(setting("DATA_DIR") ?? join(appDir, "data"));

/** PORT as a number; 0 lets the system pick a free port. A typo stops the start instead of becoming NaN. */
function portOf(value: string | undefined): number {
	if (value === undefined) {
		return 8080;
	}
	const port = Number(value);
	if (!/^\d+$/.test(value) || port > 65_535) {
		throw new Error(`PORT must be a whole number from 0 to 65535, got "${value}"`);
	}
	return port;
}

/**
 * TZ as an IANA time zone, the family's: Europe/Paris unless set. A misspelt one stops the start, rather than every
 * message and clock failing at their first date.
 */
function timeZoneOf(value: string | undefined): string {
	const zone = value?.trim() || "Europe/Paris";
	try {
		new Intl.DateTimeFormat("en", { timeZone: zone });
	} catch {
		throw new Error(`TZ must be an IANA time zone such as Europe/Paris, got "${value}"`);
	}
	return zone;
}

/** What each MODELS entry says: a model as "provider/modelId", and the thinking level of the conversations it runs. */
type ModelEntry = { model: string; thinking: string };

/** MODELS: the named models, and the entry each role uses (`agent/models.ts` checks them against the catalog). */
export type ModelsSetting = {
	models: Record<string, ModelEntry>;
	/** Every conversation's. */
	default: string;
	/** The judge of the calls of a tool on auto mode (`agent/guard.ts`). */
	guard: string;
	/** The one-shot requests: titles, tool labels, file descriptions, step recaps and tidied sentences. */
	light: string;
};

/** What MODELS may hold, at its top and in each entry. */
const MODELS_KEYS = ["models", "default", "guard", "light"];
const MODEL_ENTRY_KEYS = ["model", "thinking"];

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Variable `name`'s JSON. JSON.parse's message quotes the text, so it is told only when `quoted`: a setting that names
 * a key's variable may hold the key itself, pasted there by mistake.
 */
function jsonOf(name: string, value: string, quoted: boolean): unknown {
	try {
		return JSON.parse(value);
	} catch (error) {
		throw new Error(quoted ? `${name} must be JSON: ${(error as Error).message}` : `${name} must be JSON`);
	}
}

/** The local fake model in every role: MODELS when it is not set, and what tests run. */
export const FAUX_MODELS: ModelsSetting = {
	models: { faux: { model: "faux/faux-1", thinking: "max" } },
	default: "faux",
	guard: "faux",
	light: "faux",
};

/**
 * MODELS, the JSON map of named models and the roles that use them; `guard` and `light` fall back to `default`, and an
 * entry's thinking to `max`. Absent, the faux model is every role. A mistake stops the start, never the first message.
 */
function modelsOf(value: string | undefined): ModelsSetting {
	if (value === undefined) {
		return FAUX_MODELS;
	}
	const parsed = jsonOf("MODELS", value, true);
	if (!isObject(parsed) || !isObject(parsed.models)) {
		throw new Error('MODELS must be an object whose "models" maps a name to each model, such as {"main": {...}}');
	}
	const unknown = Object.keys(parsed).find((key) => !MODELS_KEYS.includes(key));
	if (unknown !== undefined) {
		throw new Error(`MODELS has "${unknown}", which is none of ${MODELS_KEYS.join(", ")}`);
	}
	// Without a prototype, so an entry named `__proto__` or `toString` is one like any other.
	const models: Record<string, ModelEntry> = Object.create(null);
	for (const [name, entry] of Object.entries(parsed.models)) {
		const extra = isObject(entry) ? Object.keys(entry).find((key) => !MODEL_ENTRY_KEYS.includes(key)) : undefined;
		if (
			!isObject(entry) ||
			typeof entry.model !== "string" ||
			!(entry.thinking === undefined || typeof entry.thinking === "string") ||
			extra !== undefined
		) {
			throw new Error(`MODELS entry "${name}" must be {"model": "provider/modelId"}, with an optional "thinking"`);
		}
		models[name] = { model: entry.model, thinking: entry.thinking ?? "max" };
	}
	const role = (key: "default" | "guard" | "light", fallback?: string): string => {
		const name = parsed[key] ?? fallback;
		if (name === undefined) {
			throw new Error(`MODELS must name its "${key}" entry, the model of every conversation`);
		}
		if (typeof name !== "string" || !Object.hasOwn(models, name)) {
			throw new Error(`MODELS "${key}" must name an entry of "models", got ${JSON.stringify(name)}`);
		}
		return name;
	};
	const main = role("default");
	return { models, default: main, guard: role("guard", main), light: role("light", main) };
}

/**
 * What TRANSCRIPTION and SPEECH share: an OpenAI-compatible endpoint's base, its model, and its key when it takes one.
 */
type VoiceSetting = { baseUrl: string; model: string; keyVariable?: string; key?: string };

/** TRANSCRIPTION: dictation's speech-to-text (`agent/voice.ts`), at its price per audio minute, in US dollars. */
export type TranscriptionSetting = VoiceSetting & { pricePerMinute: number };

/** SPEECH: read aloud's cloud voice (`agent/voice.ts`), at its price per million characters, in US dollars. */
export type SpeechSetting = VoiceSetting & { voice: string; pricePerMillionCharacters: number };

/** What each voice setting holds: a text, a price, or the optional name of the key's variable. */
type VoiceShape = Record<string, "text" | "price" | "variable">;

const TRANSCRIPTION_SHAPE: VoiceShape = {
	baseUrl: "text",
	model: "text",
	keyVariable: "variable",
	pricePerMinute: "price",
};
const SPEECH_SHAPE: VoiceShape = {
	baseUrl: "text",
	model: "text",
	voice: "text",
	keyVariable: "variable",
	pricePerMillionCharacters: "price",
};

/** The address ranges only a private network reaches: loopback, private, link-local, shared and unique local. */
const PRIVATE_RANGES = new BlockList();
for (const [network, prefix, type] of [
	["10.0.0.0", 8, "ipv4"],
	["100.64.0.0", 10, "ipv4"],
	["127.0.0.0", 8, "ipv4"],
	["169.254.0.0", 16, "ipv4"],
	["172.16.0.0", 12, "ipv4"],
	["192.168.0.0", 16, "ipv4"],
	["::1", 128, "ipv6"],
	["fc00::", 7, "ipv6"],
	["fe80::", 10, "ipv6"],
] as const) {
	PRIVATE_RANGES.addSubnet(network, prefix, type);
}

/**
 * Whether `hostname`, as a URL has it, is a loopback or private host: an address of PRIVATE_RANGES, or a name with no
 * dot, such as a Docker service's, or under a suffix only a private network answers.
 */
function isPrivateHost(hostname: string): boolean {
	const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
	const family = isIP(host);
	if (family !== 0) {
		return PRIVATE_RANGES.check(host, family === 4 ? "ipv4" : "ipv6");
	}
	return !host.includes(".") || /\.(localhost|local|internal|lan|home\.arpa)$/.test(host);
}

/**
 * The base address of a service the app calls, without its trailing slash: an absolute https URL, or http to a loopback
 * or private host, such as a Whisper or a Cliquet beside the app in Docker. `label` names the setting in its errors,
 * which quote the address only once it is known to hold no user name, password or query, where a secret could be, and
 * `secret` says where the secret goes instead.
 */
function baseUrlOf(label: string, value: string, example: string, secret: string): string {
	const url = URL.canParse(value) ? new URL(value) : undefined;
	if (url === undefined || !(url.protocol === "https:" || url.protocol === "http:")) {
		throw new Error(`${label} must be an absolute https URL, such as ${example}`);
	}
	if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
		throw new Error(`${label} must have no user name, password, query or fragment: ${secret}`);
	}
	if (url.protocol === "http:" && !isPrivateHost(url.hostname)) {
		// The host alone: a secret could have been pasted in the path.
		throw new Error(`${label} must be https, or http only to a loopback or private host, got http to "${url.host}"`);
	}
	return url.href.replace(/\/+$/, "");
}

/** The fields `shape` says in `parsed`, the object setting `name` holds: each there and of its kind, and no other. */
function voiceFields(name: string, parsed: Record<string, unknown>, shape: VoiceShape): Record<string, unknown> {
	const keys = Object.keys(shape);
	const unknown = Object.keys(parsed).find((key) => !keys.includes(key));
	if (unknown !== undefined) {
		throw new Error(`${name} has "${unknown}", which is none of ${keys.join(", ")}`);
	}
	const fields: Record<string, unknown> = {};
	for (const [key, kind] of Object.entries(shape)) {
		const field = Object.hasOwn(parsed, key) ? parsed[key] : undefined;
		if (kind === "variable" && field === undefined) {
			continue;
		}
		if (kind === "price" && !(typeof field === "number" && Number.isFinite(field) && field >= 0)) {
			throw new Error(`${name} "${key}" must be a price in US dollars, a number at least 0`);
		}
		if (kind !== "price" && (typeof field !== "string" || field.trim() === "")) {
			throw new Error(`${name} "${key}" must be a text${kind === "variable" ? ", or left out" : ""}`);
		}
		fields[key] = typeof field === "string" ? field.trim() : field;
	}
	return fields;
}

/** The provider's key, from the variable that `name`'s "keyVariable" names. */
function voiceKey(name: string, variable: string): string {
	// In capitals, as a variable's name is written and no provider's key is: a key pasted here is never quoted.
	if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(variable)) {
		throw new Error(
			`${name} "keyVariable" must be the name of the variable that holds the key, in capitals, such as FIREWORKS_API_KEY`,
		);
	}
	const key = setting(variable);
	if (key === undefined) {
		throw new Error(`${name} "keyVariable" names ${variable}, which is not set: set it to the provider's key`);
	}
	return key;
}

/**
 * TRANSCRIPTION or SPEECH, as JSON of `shape`, its key read from the variable its `keyVariable` names; `undefined` when
 * unset. An unknown key, a missing or mistyped one, or a named variable that is unset stops the start. No error quotes
 * a value that could be the key itself.
 */
function voiceOf(name: string, value: string | undefined, shape: VoiceShape): Record<string, unknown> | undefined {
	if (value === undefined) {
		return undefined;
	}
	const parsed = jsonOf(name, value, false);
	if (!isObject(parsed)) {
		throw new Error(`${name} must be a JSON object of ${Object.keys(shape).join(", ")}`);
	}
	const fields = voiceFields(name, parsed, shape);
	const baseUrl = baseUrlOf(
		`${name} "baseUrl"`,
		fields.baseUrl as string,
		"https://api.openai.com/v1",
		'the key goes in the variable "keyVariable" names',
	);
	const { keyVariable } = fields;
	return { ...fields, baseUrl, ...(typeof keyVariable === "string" ? { key: voiceKey(name, keyVariable) } : {}) };
}

/** TRANSCRIPTION (`voiceOf`), or `undefined` when unset: then there is no dictation. */
function transcriptionOf(value: string | undefined): TranscriptionSetting | undefined {
	return voiceOf("TRANSCRIPTION", value, TRANSCRIPTION_SHAPE) as TranscriptionSetting | undefined;
}

/** SPEECH (`voiceOf`), or `undefined` when unset: then read aloud uses only the device's own voices. */
function speechOf(value: string | undefined): SpeechSetting | undefined {
	return voiceOf("SPEECH", value, SPEECH_SHAPE) as SpeechSetting | undefined;
}

/** Where the assistant's commands run (`agent/sandbox.ts`): a Fly Sprite, or a container per conversation on Docker. */
export type SandboxConfig =
	{ kind: "sprite"; token: string; name: string } | { kind: "docker"; socket: string; image: string; name: string };

/**
 * The sandbox from SPRITES_TOKEN or DOCKER_SOCKET, or none: then there is no shell. Both stop the start, since the
 * conversations' files would be split between two places. A Sprite token needs a name, and there is no default:
 * conversation IDs start at 1 in every database, so two databases sharing a Sprite would share directories. Docker's
 * name has one, since its volumes are this machine's: a second database on it is refused until it gets its own.
 */
function sandboxOf(values: {
	token: string | undefined;
	spriteName: string | undefined;
	socket: string | undefined;
	image: string | undefined;
	name: string | undefined;
}): SandboxConfig | undefined {
	const { token, socket } = values;
	if (token !== undefined && socket !== undefined) {
		throw new Error(
			"SPRITES_TOKEN and DOCKER_SOCKET each pick where commands run: set one, the Sprite or the local Docker",
		);
	}
	if (token !== undefined) {
		if (values.spriteName === undefined) {
			throw new Error("SPRITE_NAME must name this database's own Sprite when SPRITES_TOKEN is set");
		}
		return { kind: "sprite", token, name: values.spriteName };
	}
	if (socket === undefined) {
		return undefined;
	}
	if (!socket.startsWith("/")) {
		throw new Error(`DOCKER_SOCKET is the path of Docker's unix socket, such as /var/run/docker.sock, got "${socket}"`);
	}
	const name = values.name ?? "mamilou";
	// What Docker takes as a container's and a volume's name, with room for `-work` and a conversation's ID.
	if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,39}$/.test(name)) {
		throw new Error(`SANDBOX_NAME must be up to 40 letters, digits, dots, dashes and underscores, got "${name}"`);
	}
	return { kind: "docker", socket, image: values.image ?? "mamilou-sandbox:latest", name };
}

/** A variable as set: trimmed, and unset when empty. */
function setting(name: string): string | undefined {
	return env[name]?.trim() || undefined;
}

/** Whether `value` is an email address: one line of printable ASCII with one `@` and no parentheses. */
export function isEmailAddress(value: string): boolean {
	return /^[^@()]+@[^@()]+$/.test(value) && /^[\x21-\x7e]+$/.test(value);
}

/** The variables each sign-in takes, and no other. */
const SIGN_IN_VARIABLES = {
	access: ["ACCESS_TEAM", "ACCESS_AUD"],
	header: ["IDENTITY_HEADER", "TRUSTED_PROXIES", "FAMILY"],
} as const;

/** How the app tells people apart (`server/identity.ts`). */
type SignIn =
	| { mode: "local" }
	| { mode: "access"; team: string; aud: string }
	| { mode: "header"; header: string; trustedProxies: BlockList; family: ReadonlySet<string> };

/** SIGN_IN=access: the team and the application that Cloudflare Access's tokens are checked against. */
function accessSignIn(): SignIn {
	const team = setting("ACCESS_TEAM");
	const aud = setting("ACCESS_AUD");
	if (team === undefined || aud === undefined) {
		throw new Error("SIGN_IN=access needs ACCESS_TEAM and ACCESS_AUD, the team's name and the application's AUD tag");
	}
	if (!/^[a-z0-9-]+$/i.test(team)) {
		throw new Error(`ACCESS_TEAM is the team's name, the start of <team>.cloudflareaccess.com, got "${team}"`);
	}
	return { mode: "access", team, aud };
}

/** SIGN_IN=header: the header the proxy in front names the person in, where it connects from, and who is let in. */
function headerSignIn(): SignIn {
	const header = setting("IDENTITY_HEADER");
	const proxies = setting("TRUSTED_PROXIES");
	if (header === undefined || proxies === undefined) {
		throw new Error(
			"SIGN_IN=header needs IDENTITY_HEADER, the header the proxy names the person in, and TRUSTED_PROXIES, the addresses it connects from",
		);
	}
	// A header's name, as HTTP has it (a token).
	if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(header)) {
		throw new Error(`IDENTITY_HEADER must be a header's name, such as Remote-Email, got "${header}"`);
	}
	return { mode: "header", header, trustedProxies: proxiesOf(proxies), family: familyOf(setting("FAMILY")) };
}

/**
 * SIGN_IN, how each request names its person: `access`, Cloudflare Access's signed token, with its team, the start of
 * `<team>.cloudflareaccess.com`, and its Application Audience (AUD) tag; `header`, the header a proxy in front names
 * them in, believed only from the addresses it connects from, and only for the owner and the FAMILY listed; unset, a
 * local instance, where every request is the owner's. Another mode's variable beside it stops the start, Access's
 * without SIGN_IN too: it is never guessed, and never falls back to every request being the owner's.
 */
function signInOf(mode: string | undefined): SignIn {
	if (mode !== undefined && mode !== "access" && mode !== "header") {
		throw new Error(`SIGN_IN must be access or header, or unset for a local instance, got "${mode}"`);
	}
	for (const [other, names] of Object.entries(SIGN_IN_VARIABLES)) {
		const stray = other === mode ? undefined : names.find((name) => setting(name) !== undefined);
		if (stray !== undefined) {
			throw new Error(
				mode === undefined
					? `${stray} goes with SIGN_IN=${other}: set SIGN_IN=${other} to use it, as an instance from before SIGN_IN must`
					: `${stray} goes with SIGN_IN=${other}, not SIGN_IN=${mode}`,
			);
		}
	}
	if (mode === undefined) {
		return { mode: "local" };
	}
	return mode === "access" ? accessSignIn() : headerSignIn();
}

/** TRUSTED_PROXIES: addresses and CIDR ranges, IPv4 or IPv6, comma-separated. One that is not stops the start. */
function proxiesOf(value: string): BlockList {
	const list = new BlockList();
	for (const entry of value.split(",").map((part) => part.trim())) {
		const [address = "", prefix, ...rest] = entry.split("/");
		const family = isIP(address);
		const bits = family === 4 ? 32 : 128;
		if (
			family === 0 ||
			rest.length > 0 ||
			(prefix !== undefined && !(/^\d{1,3}$/.test(prefix) && Number(prefix) <= bits))
		) {
			throw new Error(
				`TRUSTED_PROXIES must be addresses or CIDR ranges, comma-separated, such as 127.0.0.1,10.0.0.0/8, got "${entry}"`,
			);
		}
		// A range of every address would believe the header from anyone.
		if (prefix !== undefined && Number(prefix) === 0) {
			throw new Error(`TRUSTED_PROXIES must name the proxy's addresses, not every address, got "${entry}"`);
		}
		const type = family === 4 ? "ipv4" : "ipv6";
		if (prefix === undefined) {
			list.addAddress(address, type);
		} else {
			list.addSubnet(address, Number(prefix), type);
		}
	}
	return list;
}

/** FAMILY: the addresses let in beside the owner, comma-separated, in lower case. One that is not stops the start. */
function familyOf(value: string | undefined): ReadonlySet<string> {
	const family = new Set<string>();
	for (const entry of value?.split(",") ?? []) {
		const address = entry.trim().toLowerCase();
		if (!isEmailAddress(address)) {
			throw new Error(`FAMILY must be email addresses, comma-separated, got "${entry.trim()}"`);
		}
		family.add(address);
	}
	return family;
}

/**
 * The owner's address, or none: the person every request is locally, whose are the conversations, notes and projects
 * made before the app knew people, and how Wikimedia reaches whoever runs this instance, as its User-Agent policy asks
 * of every client. With a sign-in it must be an address the sign-in gives, or nobody would see the owner's things. It
 * goes in a header, so it is one line of ASCII, with no parentheses, which the User-Agent gives a meaning.
 */
function ownerOf(value: string | undefined, required: boolean): string | undefined {
	if (value === undefined) {
		if (required) {
			throw new Error("OWNER_EMAIL must name the owner's address, as the sign-in gives it, when SIGN_IN is set");
		}
		return undefined;
	}
	if (!isEmailAddress(value)) {
		throw new Error(`OWNER_EMAIL must be an email address, got "${value}"`);
	}
	return value.toLowerCase();
}

/**
 * The assistant's name, which the interface, her notifications and her prompt give her (`setAssistantName` in
 * `i18n.ts`), when the family calls her something else than the software's name. Letters, digits, spaces and the marks
 * a name has, since it goes into sentences of both languages and into the prompt.
 */
function assistantNameOf(value: string | undefined): string | undefined {
	if (value !== undefined && !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} '’.-]{0,39}$/u.test(value)) {
		throw new Error(`ASSISTANT_NAME must be a name of at most 40 letters, digits and spaces, got "${value}"`);
	}
	return value;
}

const signIn = signInOf(setting("SIGN_IN"));
const owner = ownerOf(setting("OWNER_EMAIL"), signIn.mode !== "local");

/**
 * The family calendar (`agent/google-calendar.ts`, its proposals in `agent/calendar.ts`): a Google service account's
 * JSON key, and the ID of the calendar shared with it. A key needs an ID: there is no calendar to fall back on. A key
 * that is not one stops the start, without quoting it.
 */
function calendarOf(
	key: string | undefined,
	calendarId: string | undefined,
): { calendarId: string; clientEmail: string; privateKey: string } | undefined {
	if (key === undefined) {
		return undefined;
	}
	if (calendarId === undefined) {
		throw new Error("GOOGLE_CALENDAR_ID must name the family calendar when GOOGLE_CALENDAR_KEY is set");
	}
	const parsed = serviceAccountKeyOf(key);
	if (parsed === undefined) {
		throw new Error("GOOGLE_CALENDAR_KEY must be a Google service account's JSON key, on one line");
	}
	return { calendarId, ...parsed };
}

/**
 * A Google service account's JSON key, as GOOGLE_CALENDAR_KEY holds it and as the owner types it in the catalog
 * (`agent/catalog.ts`); `undefined` when `key` is not one.
 */
export function serviceAccountKeyOf(key: string): { clientEmail: string; privateKey: string } | undefined {
	let parsed: { client_email?: unknown; private_key?: unknown } | undefined;
	try {
		parsed = JSON.parse(key);
	} catch {
		parsed = undefined;
	}
	const clientEmail = parsed?.client_email;
	const privateKey = parsed?.private_key;
	if (typeof clientEmail !== "string" || typeof privateKey !== "string" || !privateKey.includes("PRIVATE KEY")) {
		return undefined;
	}
	return { clientEmail, privateKey };
}

/**
 * APP_URL: the address people reach the app at, where a connector's sign-in comes back to
 * (`/settings/connectors/callback`). Its origin only; https, or http on the loopback for a local instance. Never read
 * from a request's Host, which could send a sign-in elsewhere.
 */
function appUrlOf(value: string | undefined): string | undefined {
	if (value === undefined) {
		return undefined;
	}
	const url = URL.canParse(value) ? new URL(value) : undefined;
	const loopback = url !== undefined && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
	if (
		url === undefined ||
		!(url.protocol === "https:" || (url.protocol === "http:" && loopback)) ||
		url.pathname !== "/" ||
		url.search !== "" ||
		url.hash !== "" ||
		url.username !== ""
	) {
		throw new Error(`APP_URL must be the app's https origin, such as https://mamilou.example.com, got "${value}"`);
	}
	return url.origin;
}

/** Length of CONNECTOR_KEY, in bytes (`agent/seal.ts`). */
const CONNECTOR_KEY_BYTES = 32;

/** CONNECTOR_KEY's bytes: 32, base64-encoded, as `openssl rand -base64 32` writes them. */
function connectorKeyOf(value: string | undefined): Uint8Array | undefined {
	if (value === undefined) {
		return undefined;
	}
	const bytes = Buffer.from(value, "base64");
	if (bytes.length !== CONNECTOR_KEY_BYTES || bytes.toString("base64") !== value) {
		throw new Error("CONNECTOR_KEY must be 32 bytes, base64-encoded: `openssl rand -base64 32` writes one");
	}
	return new Uint8Array(bytes);
}

const connectorKey = connectorKeyOf(setting("CONNECTOR_KEY"));

/** The deployment's own Cliquet (`agent/cliquet.ts`): its address, and the secret its embed API takes. */
type CliquetConfig = { url: string; embedToken: string };

/**
 * CLIQUET_URL and CLIQUET_EMBED_TOKEN: the deployment's own Cliquet, run in embed mode beside the app, and the secret
 * its embed API takes, Cliquet's own CLIQUET_EMBED_TOKEN. Without the address there is no Cliquet, and the token is
 * not used, so leaving Cliquet out takes emptying the address alone. With it, the token is required, and so is
 * CONNECTOR_KEY, which seals what the app keeps of each person's Cliquet. No error quotes the token.
 */
function cliquetOf(url: string | undefined, token: string | undefined): CliquetConfig | undefined {
	if (url === undefined) {
		return undefined;
	}
	const base = baseUrlOf("CLIQUET_URL", url, "http://cliquet:8080", "the secret goes in CLIQUET_EMBED_TOKEN");
	if (token === undefined) {
		throw new Error("CLIQUET_EMBED_TOKEN must be set with CLIQUET_URL: the secret Cliquet's embed API takes");
	}
	// What Cliquet takes, and what a header can carry.
	if (!/^[\x21-\x7e]{32,}$/.test(token)) {
		throw new Error(
			"CLIQUET_EMBED_TOKEN must be at least 32 characters, with no space, as Cliquet requires: `openssl rand -hex 32` writes one",
		);
	}
	if (connectorKey === undefined) {
		throw new Error("CONNECTOR_KEY must be set with CLIQUET_URL: what the app keeps of Cliquet is sealed with it");
	}
	return { url: base, embedToken: token };
}

/** The database's file in DATA_DIR. */
const DATABASE_FILE = "app.sqlite";

export const config = {
	/** What the family calls the assistant, when ASSISTANT_NAME says: else the software's name, Mamilou. */
	assistantName: assistantNameOf(setting("ASSISTANT_NAME")),
	port: portOf(env.PORT),
	/** The interface to listen on: loopback unless HOST says otherwise (`0.0.0.0` to reach it from another device). */
	host: setting("HOST") ?? "127.0.0.1",
	dataDir,
	databasePath: join(dataDir, DATABASE_FILE),
	/** The files people attach and the assistant hands back, each named by its SHA-256 (`agent/file-store.ts`). */
	filesDir: join(dataDir, "files"),
	/** The named models and the role of each; without MODELS, the local fake model, "faux/faux-1", is every role. */
	models: modelsOf(setting("MODELS")),
	/**
	 * Dictation's speech-to-text, an OpenAI-compatible endpoint, with its key and its price per audio minute. Without
	 * it there is no mic button.
	 */
	transcription: transcriptionOf(setting("TRANSCRIPTION")),
	/**
	 * Read aloud's cloud voice, an OpenAI-compatible endpoint, with its key and its price per million characters.
	 * Without it read aloud uses only the device's own voices.
	 */
	speech: speechOf(setting("SPEECH")),
	/** Exa API key: connects Exa's MCP server, which supplies the web tools. Without it there are none. */
	exaApiKey: setting("EXA_API_KEY"),
	/** Google Maps Platform API key: connects Google's Maps Grounding Lite MCP server (places, weather, routes). */
	googleMapsApiKey: setting("GOOGLE_MAPS_API_KEY"),
	/**
	 * Google Maps Platform key for the Maps Embed API: the maps the assistant shows. It is in the page, so the browser
	 * sees it: restrict it to that API and the app's domain. Without it the assistant shows no map.
	 */
	googleMapsEmbedKey: setting("GOOGLE_MAPS_EMBED_KEY"),
	/** The family's Google Calendar, which the assistant reads and changes with the person's approval. */
	googleCalendar: calendarOf(setting("GOOGLE_CALENDAR_KEY"), setting("GOOGLE_CALENDAR_ID")),
	/**
	 * The key the keys typed in the connectors' catalog are sealed with (`agent/seal.ts`). Without it, the owner adds
	 * only connectors that take no key, and the built-in ones keep the deployment's.
	 */
	connectorKey,
	/** The deployment's own Cliquet, run in embed mode beside the app, and its embed API's secret, or none. */
	cliquet: cliquetOf(setting("CLIQUET_URL"), setting("CLIQUET_EMBED_TOKEN")),
	/** The app's own address, which a connector's sign-in comes back to; without it no connector takes a sign-in. */
	appUrl: appUrlOf(setting("APP_URL")),
	/** Where `bash`, `read`, `write` and `edit` run: a Fly Sprite, this machine's Docker, or nowhere. */
	sandbox: sandboxOf({
		token: setting("SPRITES_TOKEN"),
		spriteName: setting("SPRITE_NAME"),
		socket: setting("DOCKER_SOCKET"),
		image: setting("SANDBOX_IMAGE"),
		name: setting("SANDBOX_NAME"),
	}),
	/**
	 * The contact the Commons tools give Wikimedia in their User-Agent (`agent/commons.ts`): the owner's address. Without
	 * it, Commons counts the app as unidentified and allows it 10 requests a minute instead of 200.
	 */
	wikimediaContact: owner,
	timeZone: timeZoneOf(env.TZ),
	/** How each request names its person: Cloudflare Access's token, a trusted proxy's header, or, locally, the owner. */
	signIn,
	/** The owner's address, `me@localhost` when none is set, which reaches nobody and so is never Wikimedia's contact. */
	ownerEmail: owner ?? "me@localhost",
} as const;
