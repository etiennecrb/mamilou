// A map the assistant showed (`show_map`, `map.ts`): Google's Maps Embed frame, its URL built here from the
// places the call named and the browser key. The page's CSP allows this one frame, and Google's scripts run inside it.

import type { MapView } from "../extensions/maps/map.ts";
import { t } from "../i18n.ts";
import type { Language } from "../shared/language.ts";

const EMBED_URL = "https://www.google.com/maps/embed/v1/";

/** The Embed API URL for a map, labelled in the reader's language. */
function mapEmbedUrl(view: MapView, key: string, language: Language): string {
	const params = new URLSearchParams({ key, language });
	if (view.mode === "place") {
		params.set("q", view.place);
	} else {
		params.set("origin", view.origin);
		params.set("destination", view.destination);
		params.set("mode", view.travelMode);
	}
	return `${EMBED_URL}${view.mode}?${params}`;
}

/**
 * The frame. Its `id` is the call's, so a transcript morph keeps it rather than load the map again. The page sends no
 * referrer, but the key may be restricted to the app's domain: the frame alone tells Google that origin, and no path.
 */
export function MapEmbed({
	id,
	view,
	apiKey,
	language,
}: {
	id: string;
	view: MapView;
	apiKey: string;
	language: Language;
}) {
	return (
		<iframe
			id={id}
			class="map-embed"
			src={mapEmbedUrl(view, apiKey, language)}
			title={t(language, view.mode === "place" ? "mapPlace" : "mapRoute")}
			loading="lazy"
			referrerpolicy="strict-origin-when-cross-origin"
			sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
			allowfullscreen
		/>
	);
}
