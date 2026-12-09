// Copies the browser libraries into public/vendor so the app serves them itself:
// no third-party CDN at runtime, and versions stay pinned by package-lock.json.
import { copyFileSync, cpSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const vendor = `${root}public/vendor`;
// Copied afresh, so a library taken off the list, or a file a new release dropped, is never served again: into a
// folder of this run's own, then swapped in whole, so two instances starting at once never copy into a folder the
// other is emptying.
const out = `${vendor}.${process.pid}`;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const files = {
	"htmx.min.js": "htmx.org/dist/htmx.min.js",
	"htmx-sse.min.js": "htmx-ext-sse/dist/sse.min.js",
	"idiomorph-ext.min.js": "idiomorph/dist/idiomorph-ext.min.js",
	"basecoat.min.js": "basecoat-css/dist/js/basecoat.min.js",
	"basecoat-sidebar.min.js": "basecoat-css/dist/js/sidebar.min.js",
	"basecoat-dropdown-menu.min.js": "basecoat-css/dist/js/dropdown-menu.min.js",
	"basecoat-combobox.min.js": "basecoat-css/dist/js/combobox.min.js",
	"basecoat-toast.min.js": "basecoat-css/dist/js/toast.min.js",
	"pdf.min.mjs": "pdfjs-dist/build/pdf.min.mjs",
	"pdf.worker.min.mjs": "pdfjs-dist/build/pdf.worker.min.mjs",
};

for (const [name, path] of Object.entries(files)) {
	copyFileSync(`${root}node_modules/${path}`, `${out}/${name}`);
}
// Each library's license, beside what the image ships of it.
const licenses = {
	"htmx-LICENSE": "htmx.org/LICENSE",
	"htmx-sse-LICENSE": "htmx-ext-sse/LICENSE",
	"idiomorph-LICENSE": "idiomorph/LICENSE",
	"basecoat-LICENSE": "basecoat-css/LICENSE.md",
	"pdfjs-LICENSE": "pdfjs-dist/LICENSE",
};
for (const [name, path] of Object.entries(licenses)) {
	copyFileSync(`${root}node_modules/${path}`, `${out}/${name}`);
}

// What PDF.js fetches by itself, by name, only for a PDF that needs it: the WebAssembly decoders of JBIG2, fax and
// JPEG 2000 images and of colour profiles (with their JavaScript fallbacks, for a browser that runs no WebAssembly),
// the CMYK profile, the standard fonts a PDF names without embedding them, and the CMaps of CJK text. Each comes
// with its license. Left out: QuickJS, the sandbox for a PDF's own scripts, which the viewer never runs.
const pdfjs = `${root}node_modules/pdfjs-dist`;
for (const folder of ["wasm", "iccs", "standard_fonts", "cmaps"]) {
	cpSync(`${pdfjs}/${folder}`, `${out}/pdfjs/${folder}`, {
		recursive: true,
		// Named within the package, so a checkout whose own path says quickjs still gets the rest.
		filter: (source) => !relative(pdfjs, source).includes("quickjs"),
	});
}
// The interface's two typefaces, Latin and Latin Extended, with their license: Inter for text, Bricolage Grotesque
// for titles. styles/app.css names them by these paths.
mkdirSync(`${out}/fonts`);
for (const file of ["inter", "bricolage-grotesque"]) {
	const dir = `${root}node_modules/@fontsource-variable/${file}`;
	for (const subset of ["latin", "latin-ext"]) {
		copyFileSync(`${dir}/files/${file}-${subset}-wght-normal.woff2`, `${out}/fonts/${file}-${subset}.woff2`);
	}
	copyFileSync(`${dir}/LICENSE`, `${out}/fonts/${file}-LICENSE`);
}
// The folder there goes aside first, as a rename can only land on nothing. Another run that swapped its copy in
// meanwhile leaves one as whole as this: then this one is the copy to drop.
const old = `${vendor}.old.${process.pid}`;
try {
	renameSync(vendor, old);
} catch {
	// Nothing there yet, or another run moved it.
}
try {
	renameSync(out, vendor);
} catch {
	rmSync(out, { recursive: true, force: true });
}
rmSync(old, { recursive: true, force: true });
console.log(`vendor: ${Object.keys(files).join(", ")}, pdfjs/, fonts/`);
