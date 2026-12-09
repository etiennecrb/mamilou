// The maps the assistant shows: a `show_map` call names a place, or two for a route, and its result carries them for
// the interface, which draws Google's Maps Embed frame (`ui/map.tsx`) where the call is in the turn. The tool calls
// nothing and holds no key: the model only names places, never the frame's HTML or URL, and the key is added by the
// page that draws it.

import { Type } from "@earendil-works/pi-ai";
import { defineExtension, defineTool, type Extension, section } from "@earendil-works/pi-durable";

export const MAP_TOOL = "show_map";

const TRAVEL_MODES = ["driving", "walking", "bicycling", "transit"] as const;
type TravelMode = (typeof TRAVEL_MODES)[number];

/** What a map shows: one place, or the way from one to another. A place is `place_id:<id>` or an address. */
export type MapView =
	| { mode: "place"; place: string }
	| { mode: "directions"; origin: string; destination: string; travelMode: TravelMode };

type MapDetails = { map: MapView };

/** The map a `show_map` result asked for, if it is one. */
export function mapOf(details: unknown): MapView | undefined {
	const map = (details as Partial<MapDetails> | undefined)?.map;
	return map?.mode === "place" || map?.mode === "directions" ? map : undefined;
}

/** Longer than any address, short enough that a map URL stays well within what browsers take. */
const MAX_PLACE = 300;

/**
 * A place as the Embed API takes it: a Place ID as `place_id:<id>`, given that way or as the Maps tools write it
 * (`places/<id>`), or else an address.
 */
function placeOf(value: string | undefined, what: string): string {
	const text = value?.trim() ?? "";
	if (text === "") {
		throw new Error(`The ${what} is missing.`);
	}
	if (text.length > MAX_PLACE) {
		throw new Error(`The ${what} is longer than ${MAX_PLACE} characters.`);
	}
	const id = text.replace(/^place_id:/, "").replace(/^places\//, "");
	if (id === text) {
		return text;
	}
	if (!/^[\w-]+$/.test(id)) {
		throw new Error(`The ${what} is not a Place ID: ${text}`);
	}
	return `place_id:${id}`;
}

type MapArgs = { place?: string; origin?: string; destination?: string; travelMode?: string };

function viewOf(args: MapArgs): MapView {
	if (args.origin !== undefined || args.destination !== undefined) {
		if (args.place !== undefined) {
			throw new Error("Give either a place, or an origin and a destination, not both.");
		}
		const travelMode = TRAVEL_MODES.find((mode) => mode === args.travelMode) ?? "driving";
		return {
			mode: "directions",
			origin: placeOf(args.origin, "origin"),
			destination: placeOf(args.destination, "destination"),
			travelMode,
		};
	}
	if (args.place === undefined) {
		throw new Error("Give a place, or an origin and a destination.");
	}
	return { mode: "place", place: placeOf(args.place, "place") };
}

const PLACE = "A Place ID from your Maps tools, written place_id:<id>, or an address with its city and country.";

const showMap = defineTool({
	name: MAP_TOOL,
	description:
		"Shows an interactive Google map in the conversation where you call it, under what you wrote before the call: one place, or a route from an origin to a destination by car, on foot, by bike or by public transport.",
	parameters: Type.Object({
		place: Type.Optional(Type.String({ description: `The one place to show. ${PLACE}` })),
		origin: Type.Optional(Type.String({ description: `Where the route starts. ${PLACE}` })),
		destination: Type.Optional(Type.String({ description: `Where the route ends. ${PLACE}` })),
		travelMode: Type.Optional(
			Type.Unsafe<TravelMode>({
				type: "string",
				enum: [...TRAVEL_MODES],
				description: "How the route is travelled: driving by default, transit for public transport.",
			}),
		),
	}),
	// Showing a map changes nothing, so a crashed call can run again.
	replay: "safe",
	execute: async (args) => {
		const map = viewOf(args);
		return {
			output: [{ type: "text", text: "The map is in the conversation, under what you wrote before this call." }],
			details: { map } satisfies MapDetails,
		};
	},
});

/**
 * When a map helps, where it shows, and that it covers public transport, which the Maps tools' routes do not. The map
 * is drawn where the call is in the turn (`ui/chat.tsx`), so the model places it by when it calls.
 */
const MAP_GUIDE = `${MAP_TOOL} puts an interactive Google map in your answer where you call it: write what introduces the map, call ${MAP_TOOL}, then go on with what follows it. Show one when seeing a place or a route helps: where something is, or how to get there. For public transport, show a transit route rather than giving lines, stops or times from memory.`;

/** The `show_map` tool and its guidance. Installed only with a key to draw maps with (`config.googleMapsEmbedKey`). */
export function mapExtension(): Extension {
	return defineExtension({ name: "map", sections: [section("map", () => MAP_GUIDE)], tools: [showMap] });
}
