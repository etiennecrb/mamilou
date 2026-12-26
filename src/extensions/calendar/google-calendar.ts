// The family's Google Calendar, through Google's Calendar API as a service account. Google's own Calendar MCP server
// takes only a person's OAuth sign-in, so the app reaches this service without MCP (ARCHITECTURE.md).
//
// The key never leaves this module. It signs the service account's tokens, which go only to Google's token endpoint
// and to the one calendar's events, by URLs built here from the configured calendar and an event ID checked to be one,
// never from a URL or path the model gives. The service account sees only what is shared with it, so Google itself
// keeps the assistant to the family calendar; and Google refuses to let a service account invite anyone, so a change
// cannot mail what the calendar holds to an address.

import { sign } from "node:crypto";

/** Who a service account is, and what it signs with. */
export type ServiceAccountKey = { clientEmail: string; privateKey: string };

const TOKEN_URL = "https://oauth2.googleapis.com/token";
/** Events only: not the calendar's settings, its sharing or other calendars. */
const SCOPE = "https://www.googleapis.com/auth/calendar.events";
const API_URL = "https://www.googleapis.com/calendar/v3/calendars";
const TOKEN_LIFETIME_S = 3600;
/** A token is renewed this long before Google says it expires. */
const RENEW_BEFORE_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;

/** An event's start or end as Google writes it: a day for an all-day event, a time otherwise. */
export type GoogleTime = { date?: string; dateTime?: string; timeZone?: string };

/** An event as Google's API has it: the fields this app reads. */
export type GoogleEvent = {
	id: string;
	etag?: string;
	status?: string;
	summary?: string;
	description?: string;
	location?: string;
	start?: GoogleTime;
	end?: GoogleTime;
	recurrence?: string[];
	/** Set on one occurrence of a repeating event: the series' id. */
	recurringEventId?: string;
	htmlLink?: string;
};

/** A start or end as it is written: `null` clears what Google holds of a field, which a change is merged into. */
export type TimeWrite = { [Field in keyof GoogleTime]: GoogleTime[Field] | null };

/** What a change writes: never attendees, so nobody is invited or mailed. */
export type EventWrite = Partial<Pick<GoogleEvent, "summary" | "description" | "location" | "recurrence">> & {
	start?: TimeWrite;
	end?: TimeWrite;
};

/** Google refused a request, or could not be reached; `status` is the HTTP status when it answered. */
export class CalendarError extends Error {
	constructor(
		message: string,
		readonly status?: number,
	) {
		super(message);
	}
}

/** Google was sent a change and gave no clear answer to it: it may be made. */
export class UnansweredWrite extends CalendarError {}

/**
 * Reads and changes the calendar's events. A request that goes wrong throws, a CalendarError when Google refused it; a
 * change that may be made all the same, an UnansweredWrite.
 */
export type CalendarClient = {
	/** The events starting between two instants (RFC 3339), occurrences of repeating events one by one, by start. */
	list(query: { timeMin: string; timeMax: string; q?: string; maxResults: number }): Promise<{
		events: GoogleEvent[];
		more: boolean;
	}>;
	get(eventId: string): Promise<GoogleEvent>;
	insert(event: EventWrite): Promise<GoogleEvent>;
	/** Changes the fields given, only if the event is still at `etag`: otherwise a 412. */
	patch(eventId: string, etag: string, event: EventWrite): Promise<GoogleEvent>;
	/** Deletes the event, only if it is still at `etag`. */
	remove(eventId: string, etag: string): Promise<void>;
};

type CalendarClientOptions = {
	key: ServiceAccountKey;
	calendarId: string;
	/** The zone Google answers in: the family's. */
	timeZone: string;
	/** Injected by a test instead of the network. */
	fetch?: typeof fetch;
	now?: () => number;
};

/**
 * Google's event IDs: base32hex, and `_<date>` for an occurrence. Never `.` or `/`, which would change the URL's path.
 */
export const EVENT_ID = /^[A-Za-z0-9_-]{1,1024}$/;

/** The JWT the service account signs to ask for a token (RFC 7523). */
function assertion(key: ServiceAccountKey, now: number): string {
	const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
	const issued = Math.floor(now / 1000);
	const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
		iss: key.clientEmail,
		scope: SCOPE,
		aud: TOKEN_URL,
		iat: issued,
		exp: issued + TOKEN_LIFETIME_S,
	})}`;
	return `${unsigned}.${sign("sha256", Buffer.from(unsigned), key.privateKey).toString("base64url")}`;
}

/** What Google says went wrong: its error's message, or the status alone. */
async function messageOf(response: Response): Promise<string> {
	try {
		// The Calendar API's errors carry a message; the token endpoint's, an error code and a description.
		const body = (await response.json()) as { error?: { message?: unknown } | string; error_description?: unknown };
		const error = body.error;
		const message = [typeof error === "object" ? error.message : undefined, body.error_description, error].find(
			(candidate): candidate is string => typeof candidate === "string" && candidate.trim() !== "",
		);
		if (message !== undefined) {
			return `${message.trim()} (HTTP ${response.status})`;
		}
	} catch {
		// Not JSON: the status says enough.
	}
	return `HTTP ${response.status}`;
}

export function googleCalendar(options: CalendarClientOptions): CalendarClient {
	const send = options.fetch ?? fetch;
	const now = options.now ?? Date.now;
	const events = `${API_URL}/${encodeURIComponent(options.calendarId)}/events`;

	let token: { value: string; expires: number } | undefined;
	let renewing: Promise<string> | undefined;

	const renew = async (): Promise<string> => {
		const response = await send(TOKEN_URL, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
				assertion: assertion(options.key, now()),
			}),
			// The assertion and the token go to Google's own endpoints and nowhere a redirect would send them.
			redirect: "error",
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
		if (!response.ok) {
			throw new CalendarError(`Google refused the service account: ${await messageOf(response)}`, response.status);
		}
		const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
		if (typeof body.access_token !== "string") {
			throw new CalendarError("Google answered the service account without a token");
		}
		const lifetime = typeof body.expires_in === "number" ? body.expires_in : TOKEN_LIFETIME_S;
		token = { value: body.access_token, expires: now() + lifetime * 1000 - RENEW_BEFORE_MS };
		return body.access_token;
	};

	/** A token still valid, renewed by one request at a time. */
	const accessToken = (): Promise<string> => {
		if (token !== undefined && token.expires > now()) {
			return Promise.resolve(token.value);
		}
		renewing ??= renew().finally(() => {
			renewing = undefined;
		});
		return renewing;
	};

	const request = async (
		method: string,
		eventId: string | undefined,
		{ query = {}, body, etag }: { query?: Record<string, string>; body?: EventWrite; etag?: string } = {},
	): Promise<unknown> => {
		if (eventId !== undefined && !EVENT_ID.test(eventId)) {
			throw new CalendarError(`"${eventId}" is not an event ID.`);
		}
		const url = new URL(eventId === undefined ? events : `${events}/${encodeURIComponent(eventId)}`);
		for (const [name, value] of Object.entries(query)) {
			url.searchParams.set(name, value);
		}
		const changes = method !== "GET";
		/** `step`'s result, once the request is sent: a change it fails for may be made all the same. */
		const answered = async <T>(step: Promise<T>): Promise<T> => {
			try {
				return await step;
			} catch (error) {
				throw changes ? new UnansweredWrite(error instanceof Error ? error.message : String(error)) : error;
			}
		};
		const attempt = async () => {
			// Outside `answered`: without a token, nothing is sent.
			const authorization = `Bearer ${await accessToken()}`;
			return answered(
				send(url, {
					method,
					headers: {
						authorization,
						...(body === undefined ? {} : { "content-type": "application/json" }),
						...(etag === undefined ? {} : { "if-match": etag }),
					},
					body: body === undefined ? undefined : JSON.stringify(body),
					redirect: "error",
					signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
				}),
			);
		};
		let response = await attempt();
		// A token revoked or expired early: one new token, one more try.
		if (response.status === 401) {
			token = undefined;
			response = await attempt();
		}
		if (!response.ok) {
			const message = await messageOf(response);
			// A server that broke may have made the change first.
			throw changes && response.status >= 500
				? new UnansweredWrite(message, response.status)
				: new CalendarError(message, response.status);
		}
		return response.status === 204 ? undefined : answered(response.json());
	};

	// Nobody is notified of a change: the family sees it in the calendar they share.
	const quiet = { sendUpdates: "none" };

	return {
		async list({ timeMin, timeMax, q, maxResults }) {
			const body = (await request("GET", undefined, {
				query: {
					timeMin,
					timeMax,
					singleEvents: "true",
					orderBy: "startTime",
					maxResults: String(maxResults),
					timeZone: options.timeZone,
					...(q === undefined ? {} : { q }),
				},
			})) as { items?: GoogleEvent[]; nextPageToken?: string };
			return { events: body.items ?? [], more: body.nextPageToken !== undefined };
		},
		async get(eventId) {
			return (await request("GET", eventId, { query: { timeZone: options.timeZone } })) as GoogleEvent;
		},
		async insert(event) {
			return (await request("POST", undefined, { query: quiet, body: event })) as GoogleEvent;
		},
		async patch(eventId, etag, event) {
			return (await request("PATCH", eventId, { query: quiet, body: event, etag })) as GoogleEvent;
		},
		async remove(eventId, etag) {
			await request("DELETE", eventId, { query: quiet, etag });
		},
	};
}
