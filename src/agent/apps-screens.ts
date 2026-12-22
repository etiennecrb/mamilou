// The screens of the family's apps, laid out afresh each time one is opened, as whoever looks at it, and the taps made
// on them: the page that draws them, read once from the service and kept, whom each acts as and in which role, and the
// panels, drawn as their call kept them (`PANELS`). `public/app/screens.js` draws what is answered here in its frame.

import type { CallToolResult } from "@earendil-works/pi-mcp";
import { type AppsLists, familyDraftNamed } from "./apps-lists.ts";
import { type KeptApps, objectOf, ownerPart, type ScreenCall } from "./apps-model.ts";
import { AppsError, type AppsReach, type AppsServerInstalled, remembered, sameApp, textOf } from "./apps-reach.ts";
import { APP_SHOW_TOOL, isBuilderTool, PANELS, SCREEN_CALL_TOOL } from "./apps-service.ts";
import { resourceUriOf } from "./catalog.ts";
import { type AppsCaller, type CliquetAccounts, FAMILY_CALLER } from "./cliquet-accounts.ts";
import type { FileStore } from "./files.ts";
import { loadsFromElsewhere } from "./screens.ts";

/**
 * How a screen lays itself out again, or opens another view: by calling `tool` with `match` among its arguments, the
 * view's name as `view` and its arguments as `arguments`, which the frame's module keeps (`public/app/screens.js`).
 */
type ScreenLayout = { tool: string; match: Record<string, string>; view: string; role?: string };

/**
 * A screen to draw: the page that draws it, kept by its hash, the arguments it was shown with, the call's result, whose
 * structured content is the screen, and how the screen lays itself out again. Or why it cannot be drawn here, with the
 * service's words when it said why: nothing to open instead, since the service has no page of its own here. A panel
 * lays itself out never (no `layout`); one shown before the app kept panels is "gone".
 */
export type ScreenAnswer =
	| { renderer: string; input: Record<string, unknown>; result: CallToolResult; layout?: ScreenLayout }
	| { fallback: "outside" | "unreachable" | "refused" | "gone"; text?: string };

/**
 * A screen of the service lays itself out with its relay, as a call of kind `view`, named by `name`, as the role its
 * `role` names: the person changes role inside the screen that way.
 */
const LAYOUT: ScreenLayout = { tool: SCREEN_CALL_TOOL, match: { kind: "view" }, view: "name", role: "role" };

/** The heaviest screens' page kept: the service's, with its styles and charts inlined, is about 1 MB. */
const RENDERER_MAX = 16_000_000;

/**
 * How long the endpoint's own word on the page that draws its screens is trusted. The service names that page by its
 * content, so a new version of it is a new address, which the next screen after this reads.
 */
const RENDERER_URI_TTL_MS = 60_000;

/**
 * The screens' pages kept once page `uri` is read as `page`: it, and the one read before it, which a screen drawn
 * a moment ago may still load. The service names each version of its page anew, so the older ones draw no screen it
 * sends now: they go, and the start's sweep removes their files.
 */
function latestPages<T>(pages: Record<string, T> | undefined, uri: string, page: T, others = 1): Record<string, T> {
	const before = Object.entries(pages ?? {}).filter(([kept]) => kept !== uri);
	return { ...Object.fromEntries(before.slice(-others)), [uri]: page };
}

/**
 * How many panels' pages are kept beside the latest: the upload panel's and the file panel's, each with the one it
 * replaced, which a chip shown before the service's last version still draws.
 */
const PANEL_PAGES_KEPT = 3;

/** A screens' page as the app has it: kept, by its hash; refused for loading code from elsewhere; or unreadable now. */
type Renderer = { sha: string } | "outside" | "unreadable";

/**
 * A result of the service as a screen takes it: its content, its structured content, and its `_meta`, where the
 * service sends the app's bar.
 */
function screenResult(result: CallToolResult): CallToolResult {
	return {
		content: result.content,
		...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
		...(result._meta === undefined ? {} : { _meta: result._meta }),
		...(result.isError === true ? { isError: true } : {}),
	};
}

type AppsScreensDeps = {
	lists: Pick<AppsLists, "kept" | "change" | "reachedAs">;
	reach: AppsReach;
	/** Whether the owner lets a person build, in the deployment's Cliquet; none without one. */
	accounts: Pick<CliquetAccounts, "mayBuild"> | undefined;
	/** Where the page that draws the screens is kept, by its hash. */
	store: Pick<FileStore, "put" | "size"> | undefined;
	/** The Harness clock. */
	now(): number;
};

export function appsScreens({ lists, reach, accounts, store, now }: AppsScreensDeps) {
	const { kept, reachedAs } = lists;
	const { direct, endpointNow } = reach;

	/** The screens' pages being read, by their `ui://` address, which a second screen waits for. */
	const rendering = new Map<string, Promise<Renderer>>();

	/**
	 * The screens' page at `uri`, read once from the family's endpoint and kept by its address: its hash in the file
	 * store, or "outside" when it loads code from elsewhere, which is kept too. One that could not be read is tried again
	 * at the next screen. A panel's page (`kind` "panels") is held to the same rules, and kept apart.
	 */
	async function rendererOf(uri: string, kind: "renderers" | "panels" = "renderers"): Promise<Renderer> {
		const keep = (pages: KeptApps["renderers"], page: { sha: string } | { refused: "outside" }) =>
			kind === "panels" ? latestPages(pages, uri, page, PANEL_PAGES_KEPT) : latestPages(pages, uri, page);
		const known = (await kept())[kind]?.[uri];
		if (known !== undefined && "refused" in known) {
			return "outside";
		}
		if (known !== undefined && "sha" in known && (await store?.size(known.sha)) !== undefined) {
			return { sha: known.sha };
		}
		if (store === undefined) {
			return "unreadable";
		}
		let pending = rendering.get(`${kind} ${uri}`);
		if (pending === undefined) {
			pending = (async () => {
				const read = await endpointNow().direct.read(uri);
				const page = read.contents.find((content) => "text" in content && typeof content.text === "string");
				const html = page !== undefined && "text" in page ? page.text : undefined;
				if (html === undefined) {
					return "unreadable" as const;
				}
				const bytes = new TextEncoder().encode(html);
				if (bytes.byteLength > RENDERER_MAX) {
					return "unreadable" as const;
				}
				if (loadsFromElsewhere(html)) {
					console.error(`the screens' page ${uri} loads code from elsewhere: its screens are not drawn`);
					await lists.change((doc) => {
						doc[kind] = keep(doc[kind], { refused: "outside" });
					});
					return "outside" as const;
				}
				const { sha } = await store.put([bytes], RENDERER_MAX);
				await lists.change((doc) => {
					doc[kind] = keep(doc[kind], { sha });
				});
				return { sha };
			})()
				.catch((error) => {
					console.error(`reading the screens' page ${uri} failed; the next screen tries again`, error);
					return "unreadable" as const;
				})
				.finally(() => rendering.delete(`${kind} ${uri}`));
			rendering.set(`${kind} ${uri}`, pending);
		}
		return pending;
	}

	/**
	 * The `ui://` pages each endpoint's tools name now, by tool, by its catalog entry, asked once a minute at most;
	 * `undefined` when it cannot be listed, which is kept as long, so a service that is down is not listed again at
	 * every screen.
	 */
	const listedUris = new Map<string, ReturnType<typeof remembered<Map<string, string> | undefined>>>();

	/** The `ui://` page tool `tool` of the family's `endpoint` names now (`listedUris`); `undefined` when unknown. */
	async function pageNow(endpoint: AppsServerInstalled, tool: string): Promise<string | undefined> {
		const id = endpoint.entry.id;
		let listed = listedUris.get(id);
		if (listed === undefined) {
			listed = remembered(now, RENDERER_URI_TTL_MS, async () => {
				try {
					// The endpoint as installed when it is asked: one built again since, its tools followed or its key
					// changed, has a connection of its own, and the one before is closed.
					const installed = reach.endpoint();
					const current = installed?.entry.id === id ? installed : endpoint;
					const pages = new Map<string, string>();
					for (const listedTool of await current.direct.list()) {
						const uri = resourceUriOf(listedTool);
						if (uri !== undefined) {
							pages.set(listedTool.name, uri);
						}
					}
					return pages;
				} catch (error) {
					console.error("listing the family's endpoint for its screens' pages failed; the last ones draw", error);
					return undefined;
				}
			});
			listedUris.clear();
			listedUris.set(id, listed);
		}
		return (await listed.get())?.get(tool);
	}

	/**
	 * The `ui://` page the family's `endpoint` draws its screens with: the one its `show` names now, not the one the
	 * owner's review kept, since the service changes that page with its versions and the screens it sends follow the
	 * new one. The page is held to the same rules whichever it is: it loads nothing from elsewhere, and it runs with no
	 * origin and no network. When the endpoint cannot be listed, the page last read, else the reviewed one.
	 */
	async function rendererUri(endpoint: AppsServerInstalled): Promise<string | undefined> {
		const last = Object.keys((await kept()).renderers ?? {}).at(-1);
		return (
			(await pageNow(endpoint, APP_SHOW_TOOL)) ??
			last ??
			endpoint.entry.tools?.find((tool) => tool.name === APP_SHOW_TOOL)?.resourceUri
		);
	}

	/**
	 * A panel's screen, drawn as its call kept it: with the page its tool names now, and the result it was handed, which
	 * names what the panel's one call may reach (`PANELS`). A panel kept without its page, from before the app kept
	 * them, says so.
	 */
	async function panelScreen(panel: NonNullable<ScreenCall["panel"]>): Promise<ScreenAnswer> {
		if (panel.kept === undefined) {
			return { fallback: "gone" };
		}
		let endpoint: AppsServerInstalled;
		try {
			endpoint = endpointNow();
		} catch {
			return { fallback: "unreachable" };
		}
		// The page its tool names now, as for the screens: the service names a panel's page by its content, and serves
		// only its latest. The one its call named when the endpoint cannot be listed.
		const page = (await pageNow(endpoint, panel.tool)) ?? panel.kept.page;
		const renderer = await rendererOf(page, "panels");
		if (renderer === "outside" || renderer === "unreadable") {
			return { fallback: renderer === "outside" ? "outside" : "unreachable" };
		}
		return {
			renderer: renderer.sha,
			input: panel.input,
			result: { content: [], structuredContent: { ...panel.kept.result } },
		};
	}

	/**
	 * A panel's call, made now as the family's account: only the one tool its panel calls (`PANELS`), naming again what
	 * its kept result named, so the upload panel fills the draft its call asked for and no other, and the file panel
	 * the reference its call made. The panel's own tool only, never the model's: it is "never" to the model.
	 */
	async function panelCall(
		panel: NonNullable<ScreenCall["panel"]>,
		name: string,
		given: Record<string, unknown> | undefined,
		caller: AppsCaller,
	): Promise<CallToolResult> {
		const rule = PANELS[panel.tool];
		if (rule === undefined || panel.kept === undefined || name !== rule.calls || given === undefined) {
			throw new AppsError("refused", `This panel calls ${rule?.calls ?? "nothing"}, not ${name}.`);
		}
		for (const field of rule.pinned) {
			const asked = panel.kept.result[field];
			if (typeof asked !== "string" || given[field] !== asked) {
				throw new AppsError("refused", `This panel sends only what its request named: ${field}.`);
			}
		}
		return screenResult(await direct(endpointNow(), rule.calls, given, caller));
	}

	/**
	 * The role a call of app `app` as `caller` acts with: `role` when given, else the first `caller` holds when they hold
	 * several, as the service's own page opens it, since the service refuses a call without one then. With one role
	 * held, none: the service takes the one held, which stays right while what was read is out of date.
	 */
	async function roleFor(app: string, role: string | undefined, caller: AppsCaller): Promise<string | undefined> {
		const held = (await reachedAs(caller)).find((row) => sameApp(row.app, app))?.roles ?? [];
		return role ?? (held.length > 1 ? held[0] : undefined);
	}

	/**
	 * Whom screen `call` acts as, for `viewer`, who looks at it: themselves, limited to the family's group in a shared
	 * conversation; but a builder's panel acts as the family's account where its call did, in a shared conversation, or
	 * for one of the family's apps it named in a private one; for a viewer who may build, and to no one else (AppsError
	 * `barred`). The conversation's audience is read with the call (`shown` in `app-pages.ts`), never the page's to say.
	 */
	async function screenCaller(call: Pick<ScreenCall, "panel" | "shared">, viewer: string): Promise<AppsCaller> {
		const { panel } = call;
		if (panel !== undefined && isBuilderTool(panel.tool)) {
			if ((await accounts?.mayBuild(viewer)) === false) {
				throw new AppsError("barred");
			}
			// As its call went, by the app it named, since the service's answer names it alone: in a private conversation, a
			// draft's call that named one of the family's apps went as the family's account, or was refused and drew no
			// panel.
			if (call.shared === true || familyDraftNamed(panel.tool, panel.input) !== undefined) {
				return FAMILY_CALLER;
			}
		}
		return { person: viewer, scope: call.shared === true ? "family" : "own" };
	}

	/** The hashes of the screens' pages kept, which the start's sweep keeps. */
	async function renderers(): Promise<string[]> {
		const { renderers, panels } = await kept();
		return [...Object.values(renderers ?? {}), ...Object.values(panels ?? {})].flatMap((page) =>
			"sha" in page ? [page.sha] : [],
		);
	}

	return {
		/** Whether `viewer` holds role `role` in the app of screen `call`, as they reach it there. */
		async holds(call: Pick<ScreenCall, "app" | "shared">, role: string, viewer: string): Promise<boolean> {
			const caller = await screenCaller(call, viewer);
			return (await reachedAs(caller)).find((row) => sameApp(row.app, call.app))?.roles.includes(role) === true;
		},
		/**
		 * Screen `call` laid out afresh for `viewer`, as them (`screenCaller`): the service's `show_app` called now, with
		 * the page that draws it. Never kept: the transcript keeps the call, and the screen is asked for again each time
		 * it is opened.
		 */
		async screen(call: ScreenCall, viewer: string): Promise<ScreenAnswer> {
			if (call.panel !== undefined) {
				return panelScreen(call.panel);
			}
			let endpoint: AppsServerInstalled;
			try {
				endpoint = endpointNow();
			} catch {
				return { fallback: "unreachable" };
			}
			const uri = await rendererUri(endpoint);
			const renderer = uri === undefined ? "outside" : await rendererOf(uri);
			if (renderer === "outside") {
				return { fallback: "outside" };
			}
			if (renderer === "unreadable") {
				return { fallback: "unreachable" };
			}
			const args = call.arguments ?? {};
			let result: CallToolResult;
			try {
				const caller = await screenCaller(call, viewer);
				const role = await roleFor(call.app, call.role, caller);
				result = await direct(
					endpoint,
					APP_SHOW_TOOL,
					{
						app: call.app,
						...(role === undefined ? {} : { role }),
						...(call.view === undefined ? {} : { view: call.view }),
						arguments: args,
					},
					caller,
				);
			} catch {
				return { fallback: "unreachable" };
			}
			if (result.isError === true || objectOf(result.structuredContent) === undefined) {
				return { fallback: "refused", text: textOf(result) };
			}
			return {
				renderer: renderer.sha,
				input: args,
				result: screenResult(result),
				layout: LAYOUT,
			};
		},
		/**
		 * A tap of `viewer` on screen `screen`: its call of the endpoint's `screen_call`, made now as them
		 * (`screenCaller`), to one of its app's actions, queries or views. Nothing else a screen asks for goes: another
		 * tool, or another app's.
		 */
		async click(
			screen: Pick<ScreenCall, "app" | "panel" | "shared">,
			name: string,
			args: unknown,
			viewer: string,
		): Promise<CallToolResult> {
			const given = objectOf(args);
			const caller = await screenCaller(screen, viewer);
			if (screen.panel !== undefined) {
				return panelCall(screen.panel, name, given, caller);
			}
			if (name !== SCREEN_CALL_TOOL || given === undefined) {
				throw new AppsError("refused", `A screen calls ${SCREEN_CALL_TOOL}, not ${name}.`);
			}
			if (typeof given.app !== "string" || !sameApp(given.app, screen.app)) {
				throw new AppsError("refused", "A screen calls its own app only.");
			}
			// The screen's own app, by its owner and name when the screen names both: a name alone in a call reaches no
			// other app the service holds under that name.
			const pinned = ownerPart(screen.app) === undefined ? given : { ...given, app: screen.app };
			return screenResult(await direct(endpointNow(), SCREEN_CALL_TOOL, pinned, caller));
		},
		renderers,
		/** Whether `sha` is a screens' page kept, the only stored file the screens' route serves. */
		async isRenderer(sha: string): Promise<boolean> {
			return (await renderers()).includes(sha);
		},
	};
}
