// The value of a stored document: copying it out of its draft, changing it only when something changes, and erasing
// from it for good.

/**
 * A detached copy of a document's value, to work on outside its draft or to keep after the commit: JSON, which is what
 * a document holds.
 */
export function plain<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Whether a document's change bumps its `erasures` counter, which marks a change that erased something: such a change
 * is stored whole (`checkpointWhen`), and Pi Durable then drops the older revisions of a session document that still
 * held what it erased.
 */
function erases(ops: readonly unknown[]): boolean {
	return ops.some((op) => Array.isArray(op) && op[0] === "s" && Array.isArray(op[1]) && op[1][0] === "erasures");
}

/** A document that keeps no history of its own: what it erases goes from every revision Pi Durable keeps. */
export type Erasable = {
	/** Counts the changes that erase something, absent before the first; each is stored whole (`checkpointWhen`). */
	erasures?: number;
};

/** Mark a change of `doc` that erased something, inside its commit: the change is stored whole (`wholeOnErasure`). */
export function markErased(doc: Erasable): void {
	doc.erasures = (doc.erasures ?? 0) + 1;
}

/** A `checkpointWhen` that stores a document whole at a change that erases something, and after `deltas` deltas. */
export function wholeOnErasure(deltas: number) {
	return (_value: unknown, ops: readonly unknown[], info: { deltasSinceBase: number }): boolean =>
		erases(ops) || info.deltasSinceBase >= deltas;
}

/**
 * `list` with `change` applied to each item, or `undefined` when it changes none: items are compared as JSON, which is
 * what a document holds.
 */
export function changed<T>(list: readonly T[], change: (item: T) => T): T[] | undefined {
	let any = false;
	const after = list.map((item) => {
		const next = change(item);
		any ||= JSON.stringify(next) !== JSON.stringify(item);
		return next;
	});
	return any ? after : undefined;
}

/** `list` with `to` in the place of `from`, each once. */
export function replaced(list: readonly string[], from: string, to: string): string[] {
	return [...new Set(list.map((item) => (item === from ? to : item)))];
}

/** The keys `record` has something under: an empty object under one is what a change taken back leaves. */
export function filledKeys(record: Readonly<Record<string, object>> | undefined): string[] {
	return Object.entries(record ?? {}).flatMap(([key, kept]) => (Object.keys(kept).length > 0 ? [key] : []));
}
