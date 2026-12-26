// Removing a person who left the family, as the administrator does it on the usage page: whom they could remove, what
// removing one would do, and the removal. One commit takes out what the app keeps for them (`removePerson` in
// `leaving.ts`): from then on nothing of theirs shows, is listed or starts again. What was under way for them is then
// stopped, their connections closed, their sign-ins revoked and their account in Cliquet deleted, once the apps they
// shared are the family's, in the background; and they are taken out again until nothing more is made as them. A
// removal the app stopped in the middle of is finished at the next start or night.

import type { Context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	defineDoc,
	type Harness,
	InboxDoc,
	LiveDoc,
	type SetTimer,
} from "@earendil-works/pi-durable";
import type { FamilyApps } from "../extensions/cliquet-apps/apps.ts";
import type { LeavingApps } from "../extensions/cliquet-apps/apps-lists.ts";
import { callerKey } from "../extensions/cliquet-apps/cliquet-accounts.ts";
import { FAMILY_ACCOUNT } from "../extensions/cliquet-apps/cliquet-login.ts";
import { CliquetPeople, isLeaving } from "../extensions/cliquet-apps/cliquet-people.ts";
import type { ConnectorHost } from "../extensions/connectors/connector-host.ts";
import { FLOW_TIMEOUT_MS, type SignIns } from "../extensions/connectors/signin.ts";
import type { Conversations } from "../extensions/conversations/conversations.ts";
import { TITLE_TIMEOUT_MS } from "../extensions/conversations/messaging.ts";
import { RECAP_TIMEOUT_MS } from "../extensions/conversations/recap.ts";
import { threadsOf } from "../extensions/conversations/threads.ts";
import { Notes, notesOf } from "../extensions/notes/notes.ts";
import { nameOf, People, type PeopleData } from "../extensions/people/people.ts";
import type { RoutineChanges } from "../extensions/routines/routine-changes.ts";
import { routinesOf } from "../extensions/routines/routines.ts";
import { payerOf } from "../extensions/usage/caps.ts";
import type { Ledger } from "../extensions/usage/usage.ts";
import { CONNECT_TIMEOUT_MS } from "../shared/mcp-connection.ts";
import { plain } from "../shared/stored.ts";
import { SPEECH_TIMEOUT_MS, TRANSCRIPTION_TIMEOUT_MS } from "../shared/voice.ts";
import { keptFor, type LeftToDo, removePerson } from "./leaving.ts";

/**
 * Why a person is not removed from the family: `owner`, they are the administrator; `appsAccount`, it is the address of
 * the family's own account in Cliquet; `family`, FAMILY still lets them in; `unknown`, the app keeps nothing of theirs
 * (`removablePeople`), as once they were removed.
 */
export type RemovalRefusal = "owner" | "appsAccount" | "family" | "unknown";

/** A person who is not removed, for `reason`: nothing changed. */
export class RemovalRefused extends Error {
	constructor(readonly reason: RemovalRefusal) {
		super(`this person is not removed (${reason})`);
	}
}

/** What removing a person would do, for the administrator to read before they confirm; or why they are not removed. */
export type Removal =
	| { refused: RemovalRefusal }
	| {
			refused?: undefined;
			/** Their name, as the app shows it. */
			name: string;
			/** Their private conversations, which go, and those they shared, which become the administrator's. */
			conversations: { private: number; shared: number };
			/** Their notes and their projects, which go. */
			notes: number;
			projects: number;
			/** Their own routines, which go, and the family's that run as them, which run as the administrator. */
			routines: { own: number; family: number };
			/** How many apps of theirs go, as last read, and those they shared, which the family keeps. */
			apps: LeavingApps;
	  };

/** What is left to do once a person was removed, which goes on by itself. */
export type Removed = {
	/** Something under way for them had not stopped yet: it acts as them until it does. */
	stopping: boolean;
	/** Cliquet has not confirmed yet that it deleted their account: it is asked again, at each start and night too. */
	appsPending: boolean;
};

/**
 * The people removed whose removal is not over, by address, each with when they were removed: what was under way for
 * them may still go on, and a conversation it goes on in may still be theirs. From the commit that removes them to the
 * one that finds nothing more of theirs; a start, or the night, finishes one that was interrupted.
 */
type RemovalsData = { people: Record<string, { at: number }> };

/** A line or two, for a minute after a removal: every change is stored whole. */
export const Removals = defineDoc<RemovalsData>({
	kind: "people.removals",
	version: 1,
	scope: "session",
	initial: () => ({ people: {} }),
	checkpointWhen: () => true,
});

/**
 * How long the request that removes a person waits for what was under way for them to stop. A run that stops does so
 * within milliseconds, and closing their connections ends the calls that would hold one; a call of a built-in server's
 * tool ignores an abort until its own timeout, a minute or so, which nobody should wait for in front of a page. It
 * waits as long, meanwhile, for their account in Cliquet to be deleted, which takes a moment when Cliquet answers.
 */
const STOPPING_WAIT_MS = 5_000;

/**
 * How long after everything stopped a person's removal looks for the last time for what was made or charged as them. It
 * outlasts each request no run holds that then stores something under their address: a dictation, a piece of speech, a
 * title, a recap, a sign-in's exchange with its server, and the check of a key they typed, which connects then lists.
 * What it made is stored within the margin. A long turn's recaps, one request after the other, could outlast it all the
 * same: while a removal is not over, `recapTurn` asks for no more of theirs. The other requests of the app's own,
 * labels, descriptions and tidied sentences, are the family's.
 */
const LATE_MS =
	Math.max(
		TRANSCRIPTION_TIMEOUT_MS,
		SPEECH_TIMEOUT_MS,
		TITLE_TIMEOUT_MS,
		RECAP_TIMEOUT_MS,
		FLOW_TIMEOUT_MS,
		2 * CONNECT_TIMEOUT_MS,
	) + 15_000;

/** How long a removal whose background work failed waits before each new try, before it is left to the next night. */
const REMOVAL_RETRIES_MS = [60_000, 5 * 60_000, 15 * 60_000];

/**
 * How many times at most a removal takes a person out again before it lets them be. Two do when they are gone; each
 * more is for something new that began as them meanwhile, so past these they are still let in, and at work.
 */
const REMOVAL_PASSES = 10;

/** What goes on for a person once a commit took them out (`stopLeft`), with what that commit says of it. */
type Stopping = Pick<LeftToDo, "going" | "kept"> & {
	/** Settles once what was under way for them stopped and their connections are closed; it never rejects. */
	stopped: Promise<void>;
	/** Settles once their sign-ins are revoked; it never rejects. */
	revoked: Promise<void>;
};

/** What a removal's own commit left to do, begun with its request: the account's deletion too (`deleteAccount`). */
type FirstLeft = Stopping & { deleting: Promise<boolean> };

/** `setTimeout`, called off as a test's clock is. */
const timeout: SetTimer = (wake, ms) => {
	const timer = setTimeout(wake, ms);
	return () => clearTimeout(timer);
};

/** What removing a person works with. */
type RemovalDeps = {
	harness: Harness;
	context: Context;
	now: () => number;
	/** How a test's clock waits, in the place of `setTimeout`. */
	setTimer?: SetTimer;
	/** Aborted when the app closes: a removal going on stops where it is, and the next start finishes it. */
	closing: AbortSignal;
	/** The administrator, by address, who is never removed: what a person removed shared is theirs. */
	owner: string;
	/** Those the app lets in as it is set up, by address: the administrator, and whom FAMILY lists. */
	known: readonly string[];
	conversations: Pick<Conversations, "threadOf" | "turnPersonOf">;
	peopleNow(): Promise<PeopleData>;
	costs: Pick<Ledger, "months" | "foldLate">;
	apps: Pick<FamilyApps, "leaving" | "left">;
	/** Whether the deployment has a Cliquet of its own, where a person removed may have an account to delete. */
	cliquet: boolean;
	routines: Pick<RoutineChanges, "stopClocks">;
	host: Pick<ConnectorHost, "drop" | "dropCaller">;
	signIns: Pick<SignIns, "revokeForgotten">;
};

export function removals(deps: RemovalDeps) {
	const { harness, context, now, setTimer = timeout, closing, owner, known } = deps;
	const { peopleNow, costs, apps, cliquet, routines, host, signIns } = deps;
	const { threadOf, turnPersonOf } = deps.conversations;

	/** Whether `work` settled before the app closes, and within `ms` when given; it goes on either way. */
	function settles(work: Promise<unknown>, ms?: number): Promise<boolean> {
		const { promise, resolve, reject } = Promise.withResolvers<boolean>();
		const giveUp = () => resolve(false);
		const disarm = ms === undefined ? undefined : setTimer(giveUp, ms, { background: false });
		closing.addEventListener("abort", giveUp, { once: true });
		work.then(() => resolve(true), reject);
		if (closing.aborted) {
			giveUp();
		}
		return promise.finally(() => {
			disarm?.();
			closing.removeEventListener("abort", giveUp);
		});
	}

	/** Settles after `ms`, or as the app closes. */
	const pause = (ms: number) => settles(new Promise(() => {}), ms);

	/** Why the person at `email` is not removed; `undefined` when they can be. */
	async function removalRefusal(email: string): Promise<RemovalRefusal | undefined> {
		if (email === owner) {
			return "owner";
		}
		const login = (await harness.snapshot(CliquetPeople, context))?.people[email]?.account?.login;
		if (email === FAMILY_ACCOUNT.email || login === FAMILY_ACCOUNT.login) {
			return "appsAccount";
		}
		if (known.includes(email)) {
			return "family";
		}
		return (await removablePeople()).some((person) => person.email === email) ? undefined : "unknown";
	}

	/**
	 * Everyone the administrator could remove, by name: whoever something is kept for that a removal takes out
	 * (`keptFor`), and those FAMILY lists, whom the page says are to be taken out of it first. Not the administrator, the
	 * family's account in Cliquet, nor who is being removed. It reads every conversation's thread.
	 */
	async function removablePeople(): Promise<{ email: string; name: string }[]> {
		const months = await costs.months();
		const [found, people] = await harness.commit(async (tx) => {
			const found = await keptFor(tx, months);
			const accounts = (await tx.doc(CliquetPeople)).people;
			for (const email of known) {
				found.add(email);
			}
			for (const email of [owner, FAMILY_ACCOUNT.email, ...Object.keys((await tx.doc(Removals)).people)]) {
				found.delete(email);
			}
			return [
				[...found].filter((email) => accounts[email]?.account?.login !== FAMILY_ACCOUNT.login),
				plain<PeopleData>(await tx.doc(People)),
			];
		}, context);
		return found
			.map((email) => ({ email, name: nameOf(people, email) }))
			.sort((a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email));
	}

	/** What removing the person at `email` would do, as kept: it asks no service and makes them no account. */
	async function removalOf(email: string): Promise<Removal> {
		const refused = await removalRefusal(email);
		if (refused !== undefined) {
			return { refused };
		}
		const [people, theirApps] = await Promise.all([peopleNow(), apps.leaving(email)]);
		return harness.commit(
			async (tx) => ({
				name: nameOf(people, email),
				conversations: (await threadsOf(tx, email)).threads,
				...notesOf(await tx.doc(Notes), email),
				routines: await routinesOf(tx, email),
				apps: theirApps,
			}),
			context,
		);
	}

	/**
	 * Once the commit that took `leaver` out is stored, do what it `left`: stop what was under way for them, close their
	 * connections and revoke their sign-ins, all at once.
	 */
	function stopLeft(leaver: string, left: LeftToDo): Stopping {
		const stopped = Promise.allSettled([
			routines.stopClocks(left.clocks),
			...left.deleted.map(async (id) => (await harness.conversation(id, context))?.abort(context)),
			...left.staying.map((id) => stopTurnsOf(id, leaver)),
			...Object.keys(left.forgotten).map((connector) => host.drop(connector, leaver)),
			...(["own", "family"] as const).map((scope) => host.dropCaller(callerKey({ person: leaver, scope }))),
		]).then((ends) => {
			for (const end of ends) {
				if (end.status === "rejected" && !closing.aborted) {
					console.error("stopping what was under way for a person removed failed", end.reason);
				}
			}
		});
		return { kept: left.kept, going: left.going, stopped, revoked: signIns.revokeForgotten(leaver, left.forgotten) };
	}

	/**
	 * Stop what is `person`'s in conversation `id`, which stays: their waiting messages go, then the run under way is
	 * aborted if its turn is theirs, which takes back the messages waiting behind it, whoever wrote them. Someone else's
	 * run goes on.
	 */
	async function stopTurnsOf(id: ConversationId, person: string): Promise<void> {
		const [thread, inbox] = await Promise.all([threadOf(id), harness.snapshot(InboxDoc, id, context)]);
		for (const item of inbox?.items ?? []) {
			if (item.mode !== "write" && payerOf(item.entry, thread) === person) {
				await harness.abortSubmission(item.id, context, id);
			}
		}
		if ((await harness.snapshot(LiveDoc, id, context))?.run !== undefined && (await turnPersonOf(id)) === person) {
			await (await harness.conversation(id, context))?.abort(context);
		}
	}

	/**
	 * Remove the person at `email` from the family, for good: refused with a RemovalRefused, which changes nothing. Once
	 * this settles nothing of theirs shows, is listed or starts again; what was under way for them is stopped, and their
	 * account in Cliquet deleted, or either still going on after STOPPING_WAIT_MS (`Removed`). The rest goes on by itself
	 * (`finishRemoval`).
	 */
	async function removeFromFamily(email: string): Promise<Removed> {
		const refused = await removalRefusal(email);
		if (refused !== undefined) {
			throw new RemovalRefused(refused);
		}
		const begun = now();
		const months = await costs.months();
		const left = await harness.commit(async (tx) => {
			(await tx.doc(Removals)).people[email] = { at: begun };
			return removePerson(tx, email, owner, months);
		}, context);
		const first = { ...stopLeft(email, left), deleting: deleteAccount(email) };
		finishLater(email, begun, first);
		const [stopped] = await Promise.all([
			settles(first.stopped, STOPPING_WAIT_MS),
			settles(first.deleting, STOPPING_WAIT_MS),
		]);
		return { stopping: !stopped, appsPending: cliquet && (await accountWaits(email)) };
	}

	/**
	 * Delete the account in Cliquet of `leaver`, removed, once the apps they shared are the family's (`left` in
	 * `apps-lists.ts`): whether that ended before the app closed. It never rejects.
	 */
	function deleteAccount(leaver: string): Promise<boolean> {
		return settles(apps.left(leaver)).catch((error) => {
			console.error("deleting a removed person's account in Cliquet failed", error);
			return true;
		});
	}

	/** Whether the account in Cliquet of `email`, removed, is still to be deleted. */
	async function accountWaits(email: string): Promise<boolean> {
		return isLeaving((await harness.snapshot(CliquetPeople, context)) ?? CliquetPeople.definition.initial(), email);
	}

	/** The removals going on in the background, by address: a person's next one waits for the one before. */
	const underWay = new Map<string, Promise<void>>();

	/**
	 * Finish the removal of `leaver` begun at `begun` in the background, `first` being what its commit left to do; for
	 * one that was interrupted there is none. It is waited for as the app closes.
	 */
	function finishLater(leaver: string, begun: number, first?: FirstLeft): void {
		const finishing = (underWay.get(leaver) ?? Promise.resolve())
			.then(() => tryToFinish(leaver, begun, first))
			.finally(() => {
				if (underWay.get(leaver) === finishing) {
					underWay.delete(leaver);
				}
			});
		underWay.set(leaver, finishing);
	}

	/**
	 * Finish a removal (`finishRemoval`), again after each of REMOVAL_RETRIES_MS when it fails: until it is over, what a
	 * person back under that address makes would go too, so it does not wait for the night at the first failure. It
	 * never rejects, and a close stops it.
	 */
	async function tryToFinish(leaver: string, begun: number, first?: FirstLeft): Promise<void> {
		for (const wait of [...REMOVAL_RETRIES_MS, undefined]) {
			try {
				await finishRemoval(leaver, begun, first);
				return;
			} catch (error) {
				if (closing.aborted) {
					return;
				}
				const next =
					wait === undefined ? "the next night or start finishes it" : `it is tried again in ${wait / 60_000} min`;
				console.error(`finishing a person's removal failed; ${next}`, error);
			}
			if (wait === undefined) {
				return;
			}
			await pause(wait);
			if (closing.aborted) {
				return;
			}
		}
	}

	/**
	 * Finish the removals that were interrupted, at a start those a stopped process left, once the runs it left too are
	 * resumed, so they are stopped; and each night those that kept failing, so that none waits for weeks and then takes
	 * what a person back since has made. One going on in this process goes on alone. An address that is the
	 * administrator's now, or that FAMILY lets in again, loses nothing more.
	 */
	async function finishInterrupted(): Promise<void> {
		for (const [leaver, { at }] of Object.entries((await harness.snapshot(Removals, context))?.people ?? {})) {
			if (closing.aborted) {
				return;
			}
			if (known.includes(leaver)) {
				await harness.commit(async (tx) => {
					delete (await tx.doc(Removals)).people[leaver];
				}, context);
			} else if (!underWay.has(leaver)) {
				finishLater(leaver, at);
			}
		}
	}

	/** Whether the removal of `leaver` begun at `begun` is not over, as `doc` says. */
	const goesOn = (doc: Readonly<RemovalsData> | undefined, leaver: string, begun: number) =>
		doc?.people[leaver]?.at === begun;

	/**
	 * Take `leaver` out again, with what was made as them since, while their removal begun at `begun` is not over; and
	 * end it in the same commit when `ends` says so of what that left. Returns what it left, or `undefined` when the
	 * removal was over.
	 */
	async function takeOutAgain(
		leaver: string,
		begun: number,
		ends: (left: LeftToDo) => boolean,
	): Promise<LeftToDo | undefined> {
		const months = await costs.months();
		return harness.commit(async (tx) => {
			const doc = await tx.doc(Removals);
			if (!goesOn(doc, leaver, begun)) {
				return undefined;
			}
			const left = await removePerson(tx, leaver, owner, months);
			if (ends(left)) {
				delete doc.people[leaver];
			}
			return left;
		}, context);
	}

	/**
	 * What a removal does after its commit. Once what was under way for `leaver` stopped, what it was charged is folded,
	 * before a conversation it held is handed on, which the charge would follow (`foldLate`); then they are taken out
	 * again, with what it made as them meanwhile, until nothing of theirs goes on, and once more LATE_MS later. Until
	 * that last time whatever is made under their address goes, were it by them, still signed in; from then on the
	 * address is a new person's, whose things nothing here touches. Their account in Cliquet is deleted meanwhile.
	 * So each time it first reads that this removal is not over (`goesOn`), and stops if it is. When the app closes it
	 * stops where it is, and the next start finishes it.
	 */
	async function finishRemoval(leaver: string, begun: number, first?: FirstLeft): Promise<void> {
		const revoking: Promise<void>[] = [];
		const deleting = first?.deleting ?? deleteAccount(leaver);
		try {
			let waited = false;
			let out: Stopping | undefined = first;
			for (let pass = 1; pass <= REMOVAL_PASSES; pass += 1) {
				if (out !== undefined) {
					revoking.push(out.revoked);
					await settles(out.stopped);
					if (closing.aborted || !goesOn(await harness.snapshot(Removals, context), leaver, begun)) {
						return;
					}
					await costs.foldLate(leaver, owner, out.kept);
				}
				const last = (left: LeftToDo) => pass === REMOVAL_PASSES || (waited && !left.going);
				const left = await takeOutAgain(leaver, begun, last);
				if (left === undefined) {
					return;
				}
				out = stopLeft(leaver, left);
				if (!out.going) {
					if (waited) {
						break;
					}
					await pause(LATE_MS);
					waited = true;
				}
			}
			if (out !== undefined) {
				revoking.push(out.revoked);
				await settles(out.stopped);
				if (out.going && !closing.aborted) {
					console.error("a person removed still writes in the app: the sign-in still lets them in");
				}
			}
			// An account made for them meanwhile, or one Cliquet could not delete the first time.
			if ((await deleting) && (await accountWaits(leaver))) {
				await settles(apps.left(leaver));
			}
		} finally {
			await Promise.all(revoking);
		}
	}

	return {
		/** What the administrator does: whom they could remove, what removing one would do, and removing them. */
		page: { people: removablePeople, of: removalOf, remove: removeFromFamily },
		finishInterrupted,
		/** Settles once no person's removal goes on in the background. */
		async over(): Promise<void> {
			await Promise.all(underWay.values());
		},
	};
}

export type PersonRemovals = ReturnType<typeof removals>;
