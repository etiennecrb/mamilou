// Two moments of the app's runs that a test cannot stop at from outside: just after a run answered, before the commit
// that ends it and starts the next one, and the end of a round of tools. An extension of the test's own, installed last
// as each app opens, waits at the first and ends the run at the second.
import {
	defineExtension,
	defineTask,
	GenerationTask,
	Harness,
	type HarnessSettings,
	hook,
	hookTask,
	type Registry,
} from "@earendil-works/pi-durable";
import { turnEnd } from "../src/shared/waiting-calls.ts";
import { abortedBy } from "./scripted-model.ts";

let held: { reached: PromiseWithResolvers<void>; released: PromiseWithResolvers<void> } | undefined;

/** Whether each round of tools ends its run. */
export const rounds = { end: false };

/** Holds the next run once it answered: `reached` when one is, and `release` lets it end. */
export function holdRun(): { reached: Promise<void>; release(): void } {
	const reached = Promise.withResolvers<void>();
	const released = Promise.withResolvers<void>();
	held = { reached, released };
	return {
		reached: reached.promise,
		release() {
			held = undefined;
			released.resolve();
		},
	};
}

const TurnEnd = defineTask({ name: "test.turn-end", ...turnEnd });
const holding = defineExtension({
	name: "test",
	tasks: [TurnEnd],
	hooks: [
		hook(GenerationTask, {
			afterTools: () => (rounds.end ? { tasks: [hookTask(TurnEnd, null)] } : undefined),
			afterRun: async (_run, _api, { abortSignal }) => {
				held?.reached.resolve();
				// A stop, or the app that closes, does not wait for the test.
				await Promise.race([held?.released.promise, abortedBy(abortSignal)]);
				return undefined;
			},
		}),
	],
});

const open = Harness.open.bind(Harness);
Harness.open = (storage, options, context) => {
	(options.registry as unknown as Registry).install(holding);
	const { settings } = options as { settings: HarnessSettings };
	// Read at every use, as the app's own.
	const more = () => ({ ...settings, extensions: [...(settings.extensions ?? []), holding] });
	return open(storage, { ...options, settings: more }, context);
};
