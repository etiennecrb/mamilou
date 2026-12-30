// Files on their way up, a message's (app/composer.js) or a library's (app/library.js): each goes on its own, as the
// request body, and the server answers with its chip.
import { FROM_SCRIPT } from "./requests.js";

/** Whether what is dragged over the page is files. */
export const draggingFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes("Files");

/**
 * Whether the browser can read `file`, its first bytes at least: neither a folder, which a drop gives among its files,
 * nor a file moved or changed since it was picked.
 */
async function canRead(file) {
	const reader = file.stream().getReader();
	try {
		await reader.read();
		await reader.cancel();
		return true;
	} catch {
		return false;
	}
}

/**
 * Sends `file` alone in the body to `POST /files`, which stores it as it arrives and answers with its chip: `ended`
 * gets the request once it is over, however it ended, `progress` the share sent so far, and `headers` go with it. An
 * upload whose file the browser cannot read ends like one whose connection is lost: `ended` hears which it was.
 */
export function sendFile(file, ended, progress, headers = {}) {
	const request = new XMLHttpRequest();
	if (progress) {
		request.upload.addEventListener("progress", (event) => {
			if (event.lengthComputable) {
				progress(event.loaded / event.total);
			}
		});
	}
	request.addEventListener("loadend", async () => ended(request, request.status === 0 && !(await canRead(file))));
	request.open("POST", "/files");
	request.setRequestHeader("HX-Request", "true");
	request.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
	for (const [name, value] of Object.entries({ ...FROM_SCRIPT, ...headers })) {
		request.setRequestHeader(name, value);
	}
	request.send(file);
	return request;
}

/**
 * The chip the server answered an upload with, its own `UploadChip` or `RefusedChip`, or `undefined` when the answer is
 * anything else: a proxy's error page, or none at all.
 */
export function chipOf(request) {
	if (!(request.getResponseHeader("content-type") ?? "").startsWith("text/html")) {
		return undefined;
	}
	const chip = new DOMParser().parseFromString(request.responseText, "text/html").body.firstElementChild;
	return chip?.matches("li.file-chip[data-upload], li.file-chip[data-refused]") ? chip : undefined;
}
