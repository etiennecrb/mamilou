import type { Hono } from "hono";
import { config } from "../../config.ts";
import { SearchResultsList } from "../../ui/search.tsx";
import { type Env, languageOf, me } from "../http.ts";

/**
 * The global search (`ui/search.tsx`): what `q` finds of what the person reads, as the list htmx puts in the dialog.
 * An empty query answers with the latest conversations and the actions.
 */
export function searchRoutes(app: Hono<Env>): void {
	app.get("/search", async (c) => {
		const language = languageOf(c);
		const results = await me(c).search(c.req.query("q") ?? "", language);
		return c.html(
			await (<SearchResultsList results={results} language={language} timeZone={config.timeZone} />).toString(),
		);
	});
}
