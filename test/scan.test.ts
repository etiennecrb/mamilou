// Reading a long stored list item by item: a page is read only once the one before it is used up.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Conversation, Cursor } from "@earendil-works/pi-durable";
import { entriesOf, everyItem } from "../src/shared/scan.ts";

/** The numbers under `count`, given in pages, and where each page read of them started. */
function numbers(count: number) {
	const reads: number[] = [];
	const read = async (cursor: Cursor | undefined, limit: number) => {
		const from = Number(cursor?.from ?? 0);
		reads.push(from);
		const items = Array.from({ length: Math.min(limit, count - from) }, (_, index) => from + index);
		return from + limit < count ? { items, next: { from: from + limit } } : { items };
	};
	return { read, reads };
}

test("a stored list is read to its end in its order, however many pages it takes", async () => {
	const { read, reads } = numbers(250);
	const items: number[] = [];
	for await (const item of everyItem(read)) {
		items.push(item);
	}
	assert.deepEqual(
		items,
		Array.from({ length: 250 }, (_, index) => index),
	);
	assert.deepEqual(reads, [0, 100, 200]);
});

test("a search that stops early, or takes only so many entries, reads no page past them", async () => {
	const stopped = numbers(250);
	for await (const item of everyItem(stopped.read)) {
		if (item === 99) {
			break;
		}
	}
	assert.deepEqual(stopped.reads, [0]);

	const { read, reads } = numbers(250);
	const conversation = {
		entries: (_query: unknown, limit: number, cursor: Cursor | undefined) => read(cursor, limit),
	} as unknown as Conversation;
	let taken = 0;
	for await (const _ of entriesOf(conversation, {}, BACKGROUND_CONTEXT, 100)) {
		taken += 1;
	}
	assert.equal(taken, 100);
	assert.deepEqual(reads, [0], "the hundredth is the last of its page");
});
