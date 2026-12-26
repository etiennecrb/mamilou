// How large a file may be, and how a size is written.

/** Largest file a person can attach, or the assistant can hand over. */
export const FILE_MAX = 25_000_000;

/** The size from which one written with a decimal reads in MB: just below, it would round to "1000.0 kB". */
export const MEGABYTE_FROM = 999_950;

/** A size as the model reads it, in English: "512 bytes", "1.2 kB", "3.4 MB". */
export function formatSize(bytes: number): string {
	if (bytes < 1000) {
		return `${bytes} bytes`;
	}
	if (bytes < MEGABYTE_FROM) {
		return `${(bytes / 1000).toFixed(1)} kB`;
	}
	return `${(bytes / 1_000_000).toFixed(1)} MB`;
}
