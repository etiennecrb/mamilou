// Who reads a routine: the person it is of, by their address, or the whole family.

/** Who reads a conversation: one person, who reaches their own routines and the family's, or the family, its own. */
export type Audience = { person: string } | { family: true };

/** Whether `audience` reaches what is `owner`'s, the family's when it is `undefined`. */
export function reaches(audience: Audience, owner: string | undefined): boolean {
	return owner === undefined || ("person" in audience && audience.person === owner);
}
