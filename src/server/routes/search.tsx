import type { Hono } from "hono";
import { config } from "../../config.ts";
import { SearchResultsList } from "../../ui/search.tsx";
import { type Env, languageOf } from "../http.ts";
import type { Views } from "../views.tsx";

/**
 * The global search (`ui/search.tsx`): what `q` finds of what the person reads, as the list htmx puts in the dialog.
 * An empty query answers with the latest conversations and the actions.
 */
export function searchRoutes(app: Hono<Env>, views: Views): void {
	app.get("/search", async (c) => {
		const language = languageOf(c);
		const results = await views.me(c).search(c.req.query("q") ?? "", language);
		const html = await (
			<SearchResultsList results={results} language={language} timeZone={config.timeZone} />
		).toString();
		return c.html(html ?? "");
	});
}
