// The screens of the family's apps, laid out afresh each time one is opened, as whoever looks at it, and the taps made
// on them: the page that draws them, read once from the service and kept, whom each acts as and in which role, and the
// panels, drawn as their call kept them (`PANELS`). `public/app/screens.js` draws what is answered here in its frame.

import type { CallToolResult } from "@earendil-works/pi-mcp";
import { type AppsLists, familyDraftNamed } from "./apps-lists.ts";
import { objectOf, ownerPart, type ScreenCall } from "./apps-model.ts";
import { AppsError, type AppsReach, remembered, sameApp, textOf } from "./apps-reach.ts";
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
 * How long the service's own word on the pages that draw its screens is trusted. It names each page by its content, so
 * a new version of one is a new address, which the next screen after this reads.
 */
const PAGES_TTL_MS = 60_000;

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

/**
 * The page that draws a screen, kept by its hash; or why nothing draws it here: the page loads code from `outside`, or
 * is `unreachable` now.
 */
type Renderer = { sha: string } | { fallback: "outside" | "unreachable" };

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

	/** The pages being read, by kind and `ui://` address, which a second screen waits for. */
	const rendering = new Map<string, Promise<Renderer>>();

	/**
	 * Read the page at `uri` from the service and keep it among the pages of `kind`, by its address: its hash in the
	 * file store, or its refusal when it loads code from elsewhere. One that cannot be read is not kept.
	 */
	async function readRenderer(uri: string, kind: "renderers" | "panels"): Promise<Renderer> {
		const keep = (page: { sha: string } | { refused: "outside" }) =>
			lists.change((doc) => {
				doc[kind] = latestPages(doc[kind], uri, page, kind === "panels" ? PANEL_PAGES_KEPT : 1);
			});
		const { contents } = await reach.installed().direct.read(uri);
		const html = contents.flatMap((content) => ("text" in content ? [content.text] : []))[0];
		const bytes = html === undefined ? undefined : new TextEncoder().encode(html);
		if (html === undefined || bytes === undefined || bytes.byteLength > RENDERER_MAX || store === undefined) {
			return { fallback: "unreachable" };
		}
		if (loadsFromElsewhere(html)) {
			console.error(`the screens' page ${uri} loads code from elsewhere: its screens are not drawn`);
			await keep({ refused: "outside" });
			return { fallback: "outside" };
		}
		const { sha } = await store.put([bytes], RENDERER_MAX);
		await keep({ sha });
		return { sha };
	}

	/**
	 * The page at `uri`, as kept, or read once now (`readRenderer`): one that cannot be read is tried again at the next
	 * screen. A panel's page (`panels`) is held to the same rules as the screens' (`renderers`), and kept apart.
	 */
	async function rendererOf(uri: string, kind: "renderers" | "panels"): Promise<Renderer> {
		const known = (await kept())[kind]?.[uri];
		if (known !== undefined && "refused" in known) {
			return { fallback: "outside" };
		}
		if (known !== undefined && (await store?.size(known.sha)) !== undefined) {
			return { sha: known.sha };
		}
		const key = `${kind} ${uri}`;
		let pending = rendering.get(key);
		if (pending === undefined) {
			pending = readRenderer(uri, kind)
				.catch((error): Renderer => {
					console.error(`reading the screens' page ${uri} failed; the next screen tries again`, error);
					return { fallback: "unreachable" };
				})
				.finally(() => rendering.delete(key));
			rendering.set(key, pending);
		}
		return pending;
	}

	/**
	 * The `ui://` pages the service's tools name now, by tool, asked once a minute at most; `undefined` when it cannot be
	 * asked, which is kept as long, so a service that is down is not asked again at every screen.
	 */
	const pagesNow = remembered(now, PAGES_TTL_MS, async () => {
		try {
			const pages = new Map<string, string>();
			for (const tool of await reach.installed().direct.list()) {
				const uri = resourceUriOf(tool);
				if (uri !== undefined) {
					pages.set(tool.name, uri);
				}
			}
			return pages;
		} catch (error) {
			console.error("listing the family's apps service for its screens' pages failed; the last ones draw", error);
			return undefined;
		}
	});

	/**
	 * The `ui://` page that draws the screens: the one `show_app` names now, since the service changes it with its
	 * versions and the screens it sends follow the new one. When it cannot be asked, the page last read, else the one
	 * its tools named as last listed. Whichever it is, it is held to the same rules: it loads nothing from elsewhere,
	 * and runs with no origin and no network.
	 */
	async function screensPage(): Promise<string | undefined> {
		const last = Object.keys((await kept()).renderers ?? {}).at(-1);
		return (
			(await pagesNow())?.get(APP_SHOW_TOOL) ??
			last ??
			reach.service()?.tools.find((tool) => tool.name === APP_SHOW_TOOL)?.resourceUri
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
		if (reach.service() === undefined) {
			return { fallback: "unreachable" };
		}
		// The service names a panel's page by its content too, and serves only its latest. The one its call named when the
		// service cannot be asked.
		const page = await rendererOf((await pagesNow())?.get(panel.tool) ?? panel.kept.page, "panels");
		if ("fallback" in page) {
			return page;
		}
		return {
			renderer: page.sha,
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
		return screenResult(await reach.call(rule.calls, given, caller));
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
			if (reach.service() === undefined) {
				return { fallback: "unreachable" };
			}
			const uri = await screensPage();
			const page: Renderer = uri === undefined ? { fallback: "outside" } : await rendererOf(uri, "renderers");
			if ("fallback" in page) {
				return page;
			}
			const args = call.arguments ?? {};
			let result: CallToolResult;
			try {
				const caller = await screenCaller(call, viewer);
				const role = await roleFor(call.app, call.role, caller);
				result = await reach.call(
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
			return { renderer: page.sha, input: args, result: screenResult(result), layout: LAYOUT };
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
			return screenResult(await reach.call(SCREEN_CALL_TOOL, pinned, caller));
		},
		renderers,
		/** Whether `sha` is a screens' page kept, the only stored file the screens' route serves. */
		async isRenderer(sha: string): Promise<boolean> {
			return (await renderers()).includes(sha);
		},
	};
}
