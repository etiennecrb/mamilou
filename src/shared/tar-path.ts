// Which paths a ustar archive holds, for whoever writes one and whoever picks what goes in it.

/**
 * A path as a ustar header holds it: whole in the name field up to 100 bytes, else split at a slash into a prefix of
 * up to 155 bytes and a name of up to 100. `undefined` when it does not fit either way.
 */
export function tarPath(path: string): { prefix: string; name: string } | undefined {
	if (Buffer.byteLength(path) <= 100) {
		return { prefix: "", name: path };
	}
	const cut = [...path.matchAll(/\//g)]
		.map((match) => match.index)
		.find((at) => Buffer.byteLength(path.slice(0, at)) <= 155 && Buffer.byteLength(path.slice(at + 1)) <= 100);
	return cut === undefined ? undefined : { prefix: path.slice(0, cut), name: path.slice(cut + 1) };
}

/** Whether a file at this path, and each folder above it, fits in an archive. */
export function fitsArchive(path: string): boolean {
	const segments = path.split("/");
	return segments.every(
		(_, depth) =>
			tarPath(depth === segments.length - 1 ? path : `${segments.slice(0, depth + 1).join("/")}/`) !== undefined,
	);
}
