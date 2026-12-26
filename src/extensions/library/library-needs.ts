// What the library needs of the app it is in: a yes before it gives a file asked for, and what its files are described
// with (`describing.ts`).

import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import type { Harness, ToolExecutionApi } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { Charge } from "../../shared/complete.ts";
import type { FileStore } from "../../shared/file-store.ts";

/** What the app gives the library. */
export type LibraryNeeds = {
	/**
	 * Who said yes to the call that `api` is, and what it then does: what the tool's rule of `libraryApprovals` made of
	 * their choice (`choose`). `undefined` when nobody did, whatever the reason: the call then gives nothing.
	 */
	allowed: (
		api: Pick<ToolExecutionApi, "memo">,
		context: Context,
	) => Promise<{ by: string; runs: JsonValue } | undefined>;
	harness: Harness;
	store: FileStore;
	models: Models;
	model: Model<Api>;
	/** Where a file is read, apart from every conversation; `undefined` without a sandbox: then no file is described. */
	reading: () => ExecutionEnv | undefined;
	/** The number each library goes by. */
	libraries: () => Promise<number[]>;
	/** Ends the requests on close. */
	signal: AbortSignal;
	/** Counts what each description costs. */
	charge: Charge;
};
