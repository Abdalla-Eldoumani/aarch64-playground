/**
 * The themes a reader can pick, in the order the picker shows them. The ids
 * never change: saved choices and `?theme=` links name them. Colours live in
 * tokens.ts.
 */
export const THEMES = [
  { id: "dark", name: "dark", kind: "dark", sheet: "Night copy" },
  { id: "light", name: "light", kind: "light", sheet: "Green bar" },
  { id: "high-contrast", name: "high contrast", kind: "dark", sheet: "Black and white" },
  { id: "midnight", name: "midnight", kind: "dark", sheet: "Blueprint" },
  { id: "ember", name: "ember", kind: "dark", sheet: "Kraft" },
  { id: "forest", name: "forest", kind: "dark", sheet: "Chalkboard" },
  { id: "dusk", name: "dusk", kind: "dark", sheet: "Carbon copy" },
  { id: "paper", name: "paper", kind: "light", sheet: "Ruled pad" },
  { id: "glacier", name: "glacier", kind: "light", sheet: "Engineering pad" },
  { id: "rose", name: "rose", kind: "light", sheet: "Pink copy" },
] as const satisfies readonly {
  id: string;
  name: string;
  kind: "dark" | "light";
  /** The kind of paper it is, which the picker says under the name. */
  sheet: string;
}[];

export type ThemeId = (typeof THEMES)[number]["id"];

export const THEME_IDS: readonly ThemeId[] = THEMES.map((t) => t.id);

/** Where the choice is saved; the pre-paint script reads the same key. */
export const THEME_STORAGE_KEY = "aarch64-playground:theme";

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && (THEME_IDS as readonly string[]).includes(value);
}

export function themeInfo(id: ThemeId): (typeof THEMES)[number] {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}
