// The static files: where they are, the routes they are served on, and the build id their URLs carry.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The served files, found from this module (in `src/server/` or `dist/server/`), not from the current directory. */
export const PUBLIC_DIR = fileURLToPath(new URL("../../public", import.meta.url));

const APP_FILES = [
	"app.css",
	"theme.js",
	"offline.js",
	"sw.js",
	"icon.svg",
	"icon-192.png",
	"icon-512.png",
	"icon-maskable-192.png",
	"icon-maskable-512.png",
	"icon-apple-180.png",
	"icon-badge.png",
	"screenshot-wide-en.png",
	"screenshot-wide-fr.png",
	"screenshot-narrow-en.png",
	"screenshot-narrow-fr.png",
].map((name) => join(PUBLIC_DIR, name));
const VENDOR_DIR = join(PUBLIC_DIR, "vendor");
/** The page's own modules (`public/app/`), which import each other by relative paths. */
const MODULES_DIR = join(PUBLIC_DIR, "app");

/** The routes the files of `PUBLIC_DIR` are served on, which the page and the manifest name with `?v=`. */
export const ASSET_ROUTES = [
	"/app.css",
	"/app/*",
	"/theme.js",
	"/offline.js",
	"/sw.js",
	"/vendor/*",
	"/icon*",
	"/screenshot*",
] as const;

/** Whether `path` is one of the assets (`ASSET_ROUTES`). */
export function isAssetPath(path: string): boolean {
	return ASSET_ROUTES.some((route) => (route.endsWith("*") ? path.startsWith(route.slice(0, -1)) : path === route));
}

let cached: { stamp: string; version: string } | undefined;

/** The scripts and styles in `dir`, sorted; none when it is missing, as the vendor directory is before the build. */
function scriptsIn(dir: string): string[] {
	try {
		return readdirSync(dir)
			.filter((name) => /\.(?:m?js|css)$/.test(name))
			.sort()
			.map((name) => join(dir, name));
	} catch {
		return [];
	}
}

/**
 * The files the version covers: the page's modules, scripts and styles, the service worker and the offline page's
 * script, and the icons and screenshots the manifest lists. Missing files are tolerated: the page still renders.
 */
function assetFiles(): string[] {
	return [...APP_FILES, ...scriptsIn(MODULES_DIR), ...scriptsIn(VENDOR_DIR)];
}

function stampOf(files: string[]): string {
	return files
		.map((file) => {
			try {
				const stats = statSync(file);
				return `${file}:${stats.mtimeMs}:${stats.size}`;
			} catch {
				return `${file}:missing`;
			}
		})
		.join("|");
}

/**
 * A short build id for `?v=` on the page's assets. Stat-only on the common path; the content hash is recomputed
 * only when a file's mtime or size changes, so editing a module in `public/app/` busts its cache without a server
 * restart. Because the URL changes, those assets can be cached immutably while the HTML itself stays `no-store`.
 */
export function assetVersion(): string {
	const files = assetFiles();
	const stamp = stampOf(files);
	if (cached?.stamp === stamp) {
		return cached.version;
	}
	const hash = createHash("sha256");
	for (const file of files) {
		try {
			hash.update(readFileSync(file));
		} catch {
			hash.update("missing");
		}
	}
	const version = hash.digest("hex").slice(0, 12);
	cached = { stamp, version };
	return version;
}
