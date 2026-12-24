// The libraries' sections, the Documents page's and a project's: the files picked or dropped on one join its documents.
import { requestFailed } from "./connection.js";
import { chipOf, draggingFiles, sendFile } from "./uploads.js";
import { viewOf } from "./view.js";

/** One of a section's labels, which names `file`. */
const labelled = (label, file) => (label ?? "").replace("{name}", () => file.name);

/**
 * Adds `file` to the library `input` picks files for. It is uploaded like an attachment (`POST /files`, which answers
 * its chip), then added by its hash and name; the page comes back with it, and again over the stream once Mamilou has
 * described it. Resolves with why it was refused, or `undefined`.
 */
async function addFile(input, file) {
	const failed = labelled(input.dataset.failed, file);
	const upload = await new Promise((resolve) => sendFile(file, resolve));
	const chip = chipOf(upload);
	const value = chip?.querySelector("input[name=file]")?.value;
	if (upload.status !== 200 || !value) {
		requestFailed(upload.status);
		// A file the upload refused says why, as its chip does in the composer.
		const reason = chip?.matches("[data-refused]") && chip.querySelector(".file-chip-meta")?.textContent?.trim();
		return reason ? `${file.name}: ${reason}` : failed;
	}
	// htmx.ajax settles whatever the answer: its own event says whether the library took the file, and the app's refusal
	// (a 409) says why.
	const action = input.dataset.libraryUpload;
	let answer;
	const listen = (event) => {
		if (event.detail.requestConfig?.path === action) {
			answer = event.detail;
		}
	};
	document.addEventListener("htmx:afterRequest", listen);
	// Into its own page, which the person may have left meanwhile.
	const target = viewOf(input).querySelector("#notes-main");
	await htmx
		.ajax("POST", action, { source: input, target, swap: "morph:innerHTML", values: { file: value } })
		.catch(() => undefined);
	document.removeEventListener("htmx:afterRequest", listen);
	if (answer?.successful) {
		return undefined;
	}
	return (answer?.xhr?.status === 409 && answer.xhr.responseText) || failed;
}

/** Has the line of the section `input` picks files for say `text`, nothing when it is empty. */
function say(input, text, failed) {
	const line = input.closest(".library")?.querySelector("[data-library-status]");
	if (line) {
		line.textContent = text;
		line.hidden = text === "";
		line.classList.toggle("text-destructive", failed);
	}
}

/** By library, its input: how many picks are still to be added, and why files were refused since it last had none. */
const libraries = new WeakMap();
/** What was picked or dropped so far, added: files picked meanwhile wait for it, whichever the library. */
let added = Promise.resolve();

/**
 * Adds `files` in turn, the section's line saying which one is on its way, then, once no more were picked for that
 * library meanwhile, why any was refused.
 */
function addToLibrary(input, files) {
	const library = libraries.get(input) ?? { picks: 0, refusals: [] };
	libraries.set(input, library);
	library.picks += 1;
	const addAll = async () => {
		for (const file of files) {
			say(input, labelled(input.dataset.uploading, file), false);
			const refusal = await addFile(input, file);
			if (refusal !== undefined) {
				library.refusals.push(refusal);
			}
		}
	};
	added = added
		.then(addAll)
		.catch((error) => console.error("could not add to a library", error))
		.then(() => {
			library.picks -= 1;
			if (library.picks === 0) {
				const refusals = library.refusals.splice(0);
				say(input, refusals.join("\n"), refusals.length > 0);
			}
		});
}

document.addEventListener("click", (event) => {
	const pick = event.target.closest?.("[data-library-pick]");
	pick?.closest(".library")?.querySelector("input[data-library-upload]")?.click();
});
document.addEventListener("change", (event) => {
	const input = event.target;
	if (!input.matches?.("input[data-library-upload]")) {
		return;
	}
	addToLibrary(input, [...input.files]);
	input.value = "";
});

document.addEventListener("dragover", (event) => {
	if (draggingFiles(event) && event.target.closest?.(".library")) {
		event.preventDefault();
	}
});
document.addEventListener("drop", (event) => {
	const input = event.target.closest?.(".library")?.querySelector("input[data-library-upload]");
	if (!draggingFiles(event) || !input) {
		return;
	}
	event.preventDefault();
	addToLibrary(input, [...event.dataTransfer.files]);
});
