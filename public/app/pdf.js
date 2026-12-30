// The PDF in the panel's viewer: its pages are drawn by PDF.js, loaded the first time a PDF opens, from the addresses
// the viewer carries. Each page is a canvas as wide as the viewer, shaped like the first page until it is drawn; only
// the pages in or near sight hold their pixels, so a long file never runs a phone out of canvas memory. A page is a
// picture: its text cannot be selected and its links do not open, and the download gives the file itself.
import { requestFailed } from "./connection.js";
import { FROM_SCRIPT } from "./requests.js";

const PDF_MAX_PIXELS = 5_000_000;
let pdfjs;
// The PDF in the viewer: its loading task, document, pages and the observer that draws them.
let pdfShown;

function loadPdfjs(viewer) {
	if (!pdfjs) {
		pdfjs = import(viewer.dataset.pdfjs).then((library) => {
			library.GlobalWorkerOptions.workerSrc = viewer.dataset.pdfjsWorker;
			return library;
		});
		// Tried again the next time, after a lost connection say.
		pdfjs.catch(() => {
			pdfjs = undefined;
		});
	}
	return pdfjs;
}

/** A page not drawn, or no longer: a canvas of a few pixels in the page's shape, which the CSS stretches. */
function blankPage(page) {
	page.canvas.width = 100;
	page.canvas.height = Math.round(100 * page.ratio);
	page.drawn = false;
}

function drawPage(shown, page) {
	page.near = true;
	if (page.drawn || page.drawing || page.failed) {
		return;
	}
	page.drawing = shown.doc
		.getPage(page.number)
		.then((pdfPage) => {
			if (pdfShown !== shown || !page.near) {
				return;
			}
			const base = pdfPage.getViewport({ scale: 1 });
			page.ratio = base.height / base.width;
			const wanted = (page.canvas.clientWidth * window.devicePixelRatio) / base.width;
			const scale = Math.min(wanted, Math.sqrt(PDF_MAX_PIXELS / (base.width * base.height)));
			const viewport = pdfPage.getViewport({ scale });
			page.canvas.width = Math.floor(viewport.width);
			page.canvas.height = Math.floor(viewport.height);
			page.render = pdfPage.render({ canvas: page.canvas, viewport });
			return page.render.promise.then(() => {
				page.drawn = true;
			});
		})
		.catch((error) => {
			// Only a drawing cancelled by scrolling away is tried again: a damaged page would fail every time.
			if (error?.name !== "RenderingCancelledException") {
				page.failed = true;
				if (pdfShown === shown) {
					console.error("could not draw a PDF page", error);
					// In its place, for a blank sheet would pass for a page with nothing on it.
					const line = document.createElement("p");
					line.textContent = shown.failedLabel.replace("{page}", String(page.number));
					page.canvas.replaceWith(line);
				}
			}
		})
		.finally(() => {
			page.drawing = undefined;
			page.render = undefined;
			// Scrolled away and back while the page was being cancelled.
			if (pdfShown === shown && page.near && !page.drawn && !page.failed) {
				drawPage(shown, page);
			}
		});
}

function releasePage(page) {
	page.near = false;
	page.render?.cancel();
	if (page.drawn || page.render) {
		blankPage(page);
	}
}

/** Closes the PDF in the viewer, if any: its pages give their memory back at once, and its worker stops. */
export function stopPdf() {
	const shown = pdfShown;
	if (!shown) {
		return;
	}
	pdfShown = undefined;
	shown.observer?.disconnect();
	for (const page of shown.pages) {
		page.render?.cancel();
		page.canvas.width = 0;
		page.canvas.height = 0;
	}
	shown.task?.destroy();
}

/**
 * Draws the PDF at `url` into `box`, from the bytes the share sheet already fetched when there are any (`file`, a
 * promise of a File), so the pinned app does not download it twice. A file with a password, or one PDF.js cannot read,
 * gets a line saying so instead.
 */
export async function showPdf(viewer, box, url, file) {
	const shown = { pages: [], failedLabel: box.dataset.pageFailed ?? "" };
	pdfShown = shown;
	try {
		const library = await loadPdfjs(viewer);
		// Should the share sheet's fetch fail, PDF.js fetches the file itself.
		const source = file
			? await file.then(
					async (fetched) => ({ data: new Uint8Array(await fetched.arrayBuffer()) }),
					() => ({ url }),
				)
			: { url };
		if (pdfShown !== shown) {
			return;
		}
		const files = viewer.dataset.pdfjsFiles;
		shown.task = library.getDocument({
			...source,
			httpHeaders: FROM_SCRIPT,
			wasmUrl: `${files}wasm/`,
			iccUrl: `${files}iccs/`,
			standardFontDataUrl: `${files}standard_fonts/`,
			cMapUrl: `${files}cmaps/`,
		});
		shown.doc = await shown.task.promise;
		const first = await shown.doc.getPage(1);
		if (pdfShown !== shown) {
			return;
		}
		const { width, height } = first.getViewport({ scale: 1 });
		const count = shown.doc.numPages;
		const label = box.dataset.page ?? "";
		const sheets = document.createElement("div");
		sheets.className = "file-preview-pdf";
		const pages = new Map();
		for (let number = 1; number <= count; number++) {
			const canvas = document.createElement("canvas");
			canvas.setAttribute("role", "img");
			canvas.setAttribute("aria-label", label.replace("{page}", String(number)).replace("{count}", String(count)));
			const page = { number, canvas, ratio: height / width };
			blankPage(page);
			shown.pages.push(page);
			pages.set(canvas, page);
			sheets.append(canvas);
		}
		box.replaceChildren(sheets);
		// A screen above and below the one in sight, so a page is drawn before it scrolls in.
		shown.observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					const page = pages.get(entry.target);
					if (entry.isIntersecting) {
						drawPage(shown, page);
					} else {
						releasePage(page);
					}
				}
			},
			{ root: box, rootMargin: "100% 0px" },
		);
		for (const page of shown.pages) {
			shown.observer.observe(page.canvas);
		}
	} catch (error) {
		if (pdfShown !== shown) {
			return;
		}
		const locked = error?.name === "PasswordException";
		if (!locked) {
			console.error("could not show the PDF", error);
			// PDF.js says the status of an answer that was not the file; a PDF it cannot read has none.
			if (error?.status !== undefined) {
				requestFailed(error.status);
			}
		}
		stopPdf();
		box.textContent = (locked ? box.dataset.locked : box.dataset.failed) ?? "";
	}
}
