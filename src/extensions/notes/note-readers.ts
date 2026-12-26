// Who reads a note: the person it is of, by their address, or the whole family.

/** Who the notes are for: one person, who reads their own and the family's, or the family, which reads its own. */
export type Audience = { person: string } | { family: true };

export const FAMILY: Audience = { family: true };

/** Whether `audience` reads what is `owner`'s, the family's when it is `undefined`. */
export function reaches(audience: Audience, owner: string | undefined): boolean {
	return owner === undefined || ("person" in audience && audience.person === owner);
}

/** Whose a new note made for `audience` is: its person's, or nobody's, the family's. */
export function ownerFor(audience: Audience): string | undefined {
	return "person" in audience ? audience.person : undefined;
}
