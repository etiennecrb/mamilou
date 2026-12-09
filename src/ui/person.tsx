/** A name's first letter, for a round mark in its place. */
function initialOf(name: string): string {
	return [...name.trim()][0]?.toUpperCase() ?? "?";
}

/** Where profile picture `sha` is served, to anyone in the family. */
function pictureUrl(sha: string): string {
	return `/pictures/${sha}`;
}

/**
 * A person's round mark: their profile picture, or their name's initial while they have none, sized and coloured by
 * `class`. It is decorative, the name being beside it, unless it has a `label` to say whose it is.
 */
export function PersonMark({
	name,
	picture,
	label,
	class: className,
}: {
	name: string;
	picture?: string;
	label?: string;
	class: string;
}) {
	if (picture !== undefined) {
		return <img class={`${className} object-cover`} src={pictureUrl(picture)} alt={label ?? ""} />;
	}
	return label === undefined ? (
		<span class={className} aria-hidden="true">
			{initialOf(name)}
		</span>
	) : (
		<span class={className} role="img" aria-label={label}>
			{initialOf(name)}
		</span>
	);
}
