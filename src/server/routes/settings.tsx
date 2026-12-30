import type { Hono } from "hono";
import { MODES_LISTED, OwnModeError, type OwnModeProblem, type OwnToolMode } from "../../extensions/approvals/modes.ts";
import { CatalogError } from "../../extensions/connectors/catalog-model.ts";
import { NAME_MAX } from "../../extensions/people/people.ts";
import { t } from "../../i18n.ts";
import { ADMINISTRATORS, ConnectorRow, OwnModeLine, ownModeText } from "../../ui/connector-settings.tsx";
import { problemText } from "../../ui/connector-words.ts";
import { SignInFailedPage } from "../../ui/error-page.tsx";
import { AppsSettings, SettingsPicture } from "../../ui/settings.tsx";
import { Person } from "../../ui/sidebar.tsx";
import { fileResponse } from "../files.tsx";
import { bareFrameOf, ownModesOf, viewerOf } from "../frame.tsx";
import { type Context, type Env, field, goTo, languageOf, type Me, me, pageResponse, sayWhy } from "../http.ts";

/**
 * The person's own settings: their name and picture, what the assistant makes for them, their connectors, the devices
 * their notifications go to, and everyone's pictures.
 */
export function settingsRoutes(app: Hono<Env>): void {
	/** What a change in Settings answers: its picture, with the initial of the name, and the sidebar's foot. */
	async function profileResponse(c: Context, my: Me) {
		const viewer = await viewerOf(my);
		const language = languageOf(c);
		return c.html(
			await (
				<>
					<SettingsPicture viewer={viewer} language={language} />
					<Person viewer={viewer} language={language} oob />
				</>
			).toString(),
		);
	}

	// The name a person gives themselves, which the family's pages show.
	app.post("/settings/name", async (c) => {
		const name = field(await c.req.parseBody(), "name");
		if (name.length > NAME_MAX * 4) {
			return c.text("Bad name", 400);
		}
		const my = me(c);
		await my.setName(name);
		return profileResponse(c, my);
	});

	// Their picture, the small square app/settings.js drew from the one they picked, within MAX_BODY: any image the
	// browser shows in the page is kept, anything else is refused.
	app.post("/settings/picture", async (c) => {
		const picture = (await c.req.parseBody()).picture;
		if (!(picture instanceof File)) {
			return c.text("Bad picture", 400);
		}
		const my = me(c);
		if (!(await my.setPicture([new Uint8Array(await picture.arrayBuffer())]))) {
			return sayWhy(c, t(languageOf(c), "pictureUnreadable"), 415);
		}
		return profileResponse(c, my);
	});

	app.post("/settings/picture/remove", async (c) => {
		const my = me(c);
		await my.removePicture();
		return profileResponse(c, my);
	});

	// --- Apps --------------------------------------------------------------------------------------------------
	/**
	 * Whether they have the card of what the assistant makes for them: with the deployment's own Cliquet, when they may
	 * have it make apps. Both are what Mamilou keeps, read without asking Cliquet.
	 */
	const makesApps = async (c: Context) => c.get("agent").appsOn() && (await me(c).apps.mayBuild());

	// The card, which You fetches the first time it is seen: nothing for someone who does not have it, which takes its
	// slot away.
	app.get("/settings/apps", async (c) => {
		const my = me(c);
		if (!(await makesApps(c))) {
			return c.html("");
		}
		const sharesMade = await my.apps.sharesMade();
		return c.html(await (<AppsSettings sharesMade={sharesMade} language={languageOf(c)} />).toString());
	});

	// Whether an app the assistant makes for them in a conversation of their own is shared with the family at its first
	// publish: the switch shows what it says, so the answer is empty. Someone without the card is answered not found.
	app.post("/settings/apps/shares-made", async (c) => {
		const on = field(await c.req.parseBody(), "on") === "on";
		const my = me(c);
		if (!(await makesApps(c))) {
			return c.notFound();
		}
		await my.apps.setSharesMade(on);
		return c.body(null, 204);
	});

	// A connector their conversations have, or no longer have, from their next message: the switch in Settings shows
	// what it says, so the answer is empty. One that is not set up is not found.
	app.post("/settings/connectors/:id", async (c) => {
		const on = field(await c.req.parseBody(), "on") === "on";
		return (await me(c).connectors.choose(c.req.param("id"), on)) ? c.body(null, 204) : c.notFound();
	});

	// Their sign-in to a connector each person signs in to: the browser goes to the server's sign-in page, and comes
	// back to /settings/connectors/callback. A refusal (no such connector, no APP_URL) is onError's 409.
	app.post("/settings/connectors/:id/connect", async (c) => {
		const address = await me(c).connectors.connect(c.req.param("id"));
		return goTo(c, address.href);
	});

	// Where their browser comes back from a server's sign-in, the redirect APP_URL names: what it gave is kept, and the
	// owner's, made to read a server for its review, opens that review. One that did not complete gets a page that says
	// why.
	app.get("/settings/connectors/callback", async (c) => {
		const state = c.req.query("state") ?? "";
		const code = c.req.query("code") ?? "";
		const iss = c.req.query("iss");
		const language = languageOf(c);
		const failed = (reason: string) => pageResponse(c, <SignInFailedPage reason={reason} {...bareFrameOf(c)} />, 400);
		if (state === "" || code === "") {
			// OAuth's code for what went wrong, which says something to the owner alone.
			const error = c.req.query("error") ?? "no code";
			console.error("a connector's sign-in did not complete:", JSON.stringify(error.slice(0, 100)));
			return failed(t(language, error === "access_denied" ? "signInDeclined" : "signInErred"));
		}
		try {
			const { review } = await me(c).connectors.signedIn({ state, code, ...(iss === undefined ? {} : { iss }) });
			// Back to Settings, which shows the connector connected, or to the review the owner signed in for.
			return c.redirect(review === undefined ? "/#settings" : `/connectors/reviews/${review}`);
		} catch (error) {
			if (error instanceof CatalogError) {
				return failed(problemText(language, error.problem));
			}
			throw error;
		}
	});

	// Their own key to a connector each person's that takes one: kept once its server listed its tools with it. The
	// answer is the connector's row again, connected, or saying in place why the key was refused, its field empty: the
	// key never comes back. One no longer there answers nothing, which takes its row away.
	app.post("/settings/connectors/:id/key", async (c) => {
		const id = c.req.param("id");
		const language = languageOf(c);
		const connectors = me(c).connectors;
		let refused: string | undefined;
		try {
			await connectors.saveKey(id, field(await c.req.parseBody(), "key"));
		} catch (error) {
			if (!(error instanceof CatalogError)) {
				throw error;
			}
			refused = problemText(language, error.problem);
		}
		const setting = (await connectors.settings()).find(({ connector }) => connector.id === id);
		if (setting === undefined) {
			return c.html("");
		}
		const modes = (await ownModesOf(me(c), [setting]))[id];
		return c.html(
			await (<ConnectorRow setting={setting} modes={modes} refused={refused} language={language} />).toString(),
		);
	});

	// Their own mode on a tool of a connector each person's (`tool`, the name the model calls it by): one stricter than
	// the administrator's, or theirs again (ADMINISTRATORS). The agent checks it against the catalog now, whatever the
	// select offered. The answer is the tool's line again, with what applies, saying in place why a mode was refused, or
	// only that when the connector no longer has the tool as each person's.
	app.post("/settings/connectors/:id/modes", async (c) => {
		const id = c.req.param("id");
		const language = languageOf(c);
		const connectors = me(c).connectors;
		const form = await c.req.parseBody();
		const tool = field(form, "tool");
		const value = field(form, "mode");
		const mode = MODES_LISTED.find((listed) => listed === value);
		// A word that is neither a mode nor the administrator's, a missing one included, is no mode: looser than any.
		let problem: OwnModeProblem | undefined = mode === undefined && value !== ADMINISTRATORS ? "looser" : undefined;
		if (problem === undefined) {
			try {
				await connectors.setMode(id, tool, mode);
			} catch (error) {
				if (!(error instanceof OwnModeError)) {
					throw error;
				}
				problem = error.problem;
			}
		}
		let line: OwnToolMode | undefined;
		try {
			line = (await connectors.modes(id)).find(({ name }) => name === tool);
		} catch (error) {
			if (!(error instanceof OwnModeError)) {
				throw error;
			}
			problem ??= error.problem;
		}
		if (line === undefined) {
			problem ??= "noTool";
		}
		return c.html(
			await (
				<OwnModeLine
					connector={id}
					tool={line}
					refused={problem === undefined ? undefined : ownModeText(language, problem)}
					language={language}
				/>
			).toString(),
		);
	});

	// Their sign-in or key forgotten: Settings offers to connect it again.
	app.post("/settings/connectors/:id/disconnect", async (c) => {
		await me(c).connectors.disconnect(c.req.param("id"));
		c.header("HX-Refresh", "true");
		return c.body(null, 204);
	});

	// --- Notifications ----------------------------------------------------------------------------------------
	/**
	 * The origin the page that sent a request was loaded from, on which a notification's tap opens the app: the request's
	 * `Origin`, which the browser sets on a POST and a page cannot change. `undefined` when there is none.
	 */
	function originOf(c: Context): string | undefined {
		const origin = c.req.header("origin");
		return origin !== undefined && /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i.test(origin)
			? origin.toLowerCase()
			: undefined;
	}

	// A device's subscription to its push service (`PushSubscription.toJSON()`), when the person turns notifications on
	// in Settings, and again at every page load, which changes nothing unless it changed: the push service's address,
	// the language or whose the device is.
	app.post("/push/devices", async (c) => {
		const form = await c.req.parseBody();
		const origin = originOf(c);
		const fields = { endpoint: field(form, "endpoint"), p256dh: field(form, "p256dh"), auth: field(form, "auth") };
		if (origin === undefined || !(await me(c).push.add(fields, languageOf(c), origin))) {
			return c.text("Bad subscription", 400);
		}
		return c.body(null, 204);
	});

	app.post("/push/devices/remove", async (c) => {
		await me(c).push.remove(field(await c.req.parseBody(), "endpoint"));
		return c.body(null, 204);
	});

	// A notification that says they work, to the device the page is on. Its push service's refusal, which the page says in
	// Settings, is a 424, as a voice's failure is (`voice.tsx`): the page takes a 502 for Mamilou out of reach.
	app.post("/push/test", async (c) => {
		const sent = await me(c).push.test(field(await c.req.parseBody(), "endpoint"));
		if (sent === "sent") {
			return c.body(null, 204);
		}
		return sent === "failed" ? c.text("Push failed", 424) : c.text("Unknown device", 404);
	});

	// A person's picture, for everyone in the family, as their name is. Only a picture: no other stored file is
	// reached by its hash here.
	app.get("/pictures/:sha", async (c) => {
		const picture = await c.get("agent").picture(c.req.param("sha"));
		return picture === undefined ? c.notFound() : fileResponse(c, picture);
	});
}
