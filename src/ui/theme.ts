const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export function isTheme(value: string | undefined): value is Theme {
	return (THEMES as readonly (string | undefined)[]).includes(value);
}
