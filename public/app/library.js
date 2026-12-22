// The libraries' sections, the Documents page's and a project's: the files picked or dropped on one join its documents.
import { chipOf, draggingFiles, sendFile } from "./composer.js";
import { requestFailed } from "./connection.js";

// Each file is uploaded like an attachment (`POST /files`, which answers its chip), then added to the library by its hash
// and name; the page comes back with it, and again over the stream once Mamilou has described it.
function addToLibrary(input, files) {
	const action = input.dataset.libraryUpload;
	const status = input.closest(".library")?.querySelector("[data-library-status]");
	const say = (text, failed) => {
		if (status) {
			status.textContent = text;
			status.hidden = text === "";
			status.classList.toggle("text-destructive", failed);
		}
	};
	let queue = Promise.resolve();
	for (const file of files) {
		queue = queue.then(
			() =>
				new Promise((resolve) => {
					const failed = () =>
						say(
							(input.dataset.failed ?? "").replace("{name}", () => file.name),
							true,
						);
					say(
						(input.dataset.uploading ?? "").replace("{name}", () => file.name),
						false,
					);
					sendFile(file, (request) => {
						const chip = chipOf(request);
						const value = chip?.querySelector("input[name=file]")?.value;
						if (request.status !== 200 || !value) {
							// A file the upload refused says why, as its chip does in the composer.
							const reason = chip?.matches("[data-refused]")
								? chip.querySelector(".file-chip-meta")?.textContent?.trim()
								: undefined;
							if (reason) {
								say(`${file.name}: ${reason}`, true);
							} else {
								failed();
							}
							requestFailed(request.status);
							resolve();
							return;
						}
						// htmx.ajax settles whatever the answer: its own event says whether the library took the file, and the
						// app's refusal (a 409) says why.
						let outcome;
						const watch = (event) => {
							if (event.detail.requestConfig?.path === action) {
								outcome = event.detail;
							}
						};
						document.addEventListener("htmx:afterRequest", watch);
						htmx
							.ajax("POST", action, { target: "#notes-main", swap: "morph:innerHTML", values: { file: value } })
							.then(() => {
								if (outcome?.successful) {
									say("", false);
								} else if (outcome?.xhr?.status === 409 && outcome.xhr.responseText) {
									say(outcome.xhr.responseText, true);
								} else {
									failed();
								}
							}, failed)
							.finally(() => {
								document.removeEventListener("htmx:afterRequest", watch);
								resolve();
							});
					});
				}),
		);
	}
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
