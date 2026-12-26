// What the connectors need of the app they are in: its own connectors, beside those the owner adds, and what it
// installs with them; what others keep of a connector's tools, such as who allows their calls; and whose a conversation
// is.

import type { ConversationId, Extension, ToolRegistration, Tx } from "@earendil-works/pi-durable";
import type { McpFetch } from "@earendil-works/pi-mcp";
import type { McpConnection } from "../../shared/mcp-connection.ts";

/** A connector of the app's own, which nobody adds or removes. */
export type BuiltInConnector = {
	/** What a person's choice and a conversation's switch are kept under: fixed, since they name it. */
	id: string;
	/** Its MCP server, reached with a key of the family's in one header: the one the owner typed, else `key`. */
	mcp:
		| {
				/** Namespace of its tools (`mcp__<server>__…`) and its extension (`mcp-<server>`): transcripts name it. */
				server: string;
				url: string;
				/** The header the key goes in. */
				header: string;
				/** The deployment's key, when it has one. */
				key: string | undefined;
		  }
		| undefined;
	/**
	 * For one the app builds itself from an account (`buildAccount`), a key that is a JSON file and the ID of what it
	 * opens: whether the deployment has one. `undefined` for any other.
	 */
	account: { deployed: boolean } | undefined;
	/** Its MCP server's name, for one the app reaches and installs itself, with no key (`install` in `connector-host.ts`). */
	server: string | undefined;
	/** Its extensions beside its MCP server's, by name: the app's own tools that go with it. */
	extensions: readonly string[];
	/**
	 * The extensions of its server that a conversation has only while the connector is on there and `given` says so,
	 * inside the commit it is asked in.
	 */
	brings: readonly { extension: string; given: (tx: Tx, id: ConversationId) => Promise<boolean> }[];
	/** Its tools, by the name the model calls them by, for the page to list while it is not set up. */
	tools: readonly string[];
};

/** Who should allow a tool's calls, as a review proposes it: nobody can, a person each time, a judge, or everybody. */
export type Proposal = "never" | "ask" | "auto" | "always";

/** What a commit about the reviews let go of: the reviews over, and the connectors nobody has any more. */
export type LetGo = { reviews: string[]; connectors: string[] };

/** A server that was read for a review, to be kept with it. */
export type ReadForReview = {
	/** The review's id. */
	review: string;
	/** The mode proposed for each tool read, by the name the model calls it by. */
	proposed: Readonly<Record<string, Proposal>>;
	/** Those of them the connector has already, whose mode is the one they have. */
	known: readonly string[];
	/** Keeps the review inside the commit, and says what it let go of. */
	keep: (tx: Tx) => Promise<LetGo>;
};

/** What the owner typed for a connector the app builds from an account: the key, and the ID of what it opens. */
export type TypedAccount = { value: string; opens: string };

/** What the app gives the connectors. */
export type ConnectorsNeeds = {
	/** The app's own connectors, in the order Settings and the composer list them. */
	builtIn: readonly BuiltInConnector[];
	/** The app's own extensions before the connectors' in the list every conversation starts with. */
	head: readonly Extension[];
	/** Those after them. */
	tail: readonly Extension[];
	/** The extensions that go with a built-in connector without a key of their own, by the connector's id. */
	extras: Readonly<Record<string, readonly Extension[]>>;
	/**
	 * The extension that holds the calls of `tools` until they are allowed: the last of the list, made and installed
	 * again whenever the tools or who allows them change. `setByEach` says which connector brings a tool, for one of a
	 * connector each person's, which each may then be stricter with for themselves.
	 */
	approvals: (tools: readonly ToolRegistration[], setByEach: (name: string) => string | undefined) => Extension;
	/** Read who allows each tool's calls again, before what the owner changed is installed (`approvals`). */
	readModes: () => Promise<void>;
	/** The tools nobody allows or sets anything for, by name: the model has them where they are of use alone. */
	modeless: readonly string[];
	/**
	 * The extension of built-in connector `id` made from an account: the one the owner typed, when it is one, else the
	 * deployment's; `undefined` with neither. The same one while the account is.
	 */
	buildAccount: (id: string, typed: TypedAccount | undefined) => Extension | undefined;
	/** Whether `value`, which the owner typed as built-in connector `id`'s account, is the key of one. */
	isAccount: (id: string, value: string) => boolean;
	/** What the pages call tool `name`, which came with a connector the owner added; `undefined` once it is gone. */
	setLabel: (name: string, label: string | undefined) => void;
	/** Have the tools of a built-in connector's server named for the pages. */
	nameTools: (tools: readonly { name: string; description: string }[]) => void;
	/** What the servers a person signs in to are told the app is called. */
	clientName: () => string;
	/** Whether a tool of this name hands out access to an account: it is then proposed on Never. */
	handsOutAccess: (tool: string) => boolean;
	/** Whether the model may be offered tool `name`, as the owner set it. */
	offered: (name: string) => boolean;
	/** Inside a commit, whether `person` turned tool `name` of connector `connector` off for themselves. */
	turnedOff: (tx: Tx, person: string, connector: string, name: string) => Promise<boolean>;
	/** Opens the commit that keeps a review, and keeps in it what others have of it: the modes proposed. */
	keepReview: (read: ReadForReview) => Promise<void>;
	/**
	 * Whose conversation `id` is, and whether it is shared; for `reader`, when they are given, who must read it or it
	 * throws.
	 */
	audienceOf: (id: ConversationId, reader?: string) => Promise<{ owner: string; shared: boolean }>;
	/** Whether conversation `id` is shared, inside a commit. */
	isShared: (tx: Tx, id: ConversationId) => Promise<boolean>;
	/**
	 * Whose sign-in or key a call of conversation `id` carries: its owner's while it is private; none once it is
	 * shared, since nobody connects for another person.
	 */
	personOf: (id: ConversationId) => Promise<string | undefined>;
	/** The connection to use for a server's address instead of the network; `undefined` for the network. */
	connectionFor: (address: string) => (() => Promise<McpConnection>) | undefined;
	/**
	 * How requests to an address leave instead of through the public way out, the headers with them; `undefined` for
	 * that way.
	 */
	fetchFor: (address: string) => McpFetch | undefined;
	/** How the requests of a sign-in to the server at `address`, and to its authorization server, leave. */
	signInFetchFor: (address: string) => McpFetch;
	/** A shorter sentence for a connector than the one the owner typed; `undefined` when there is none better. */
	tidy: (label: string, sentence: string) => Promise<string | undefined>;
};
