/**
 * The color themes a person can choose. Each theme is one block of tokens in `styles/themes.css`
 * keyed by its id; this list only names them and says whether each is light or dark, which drives
 * Astryx, editors, terminals and diagrams through `data-theme`.
 */
export type AppearanceMode = 'light' | 'dark';

export const THEMES = [
  { id: 'graphite', label: 'Graphite', mode: 'dark' },
  { id: 'exec-dark', label: 'Exec Dark', mode: 'dark' },
  { id: 'indigo-night', label: 'Indigo Night', mode: 'dark' },
  { id: 'warm-stone', label: 'Warm Stone', mode: 'dark' },
  { id: 'true-black', label: 'True Black', mode: 'dark' },
  { id: 'slate', label: 'Slate', mode: 'dark' },
  { id: 'light', label: 'Exec Light', mode: 'light' },
  { id: 'paper', label: 'Paper', mode: 'light' },
] as const satisfies ReadonlyArray<{ id: string; label: string; mode: AppearanceMode }>;

export type ThemeId = (typeof THEMES)[number]['id'];

export const DEFAULT_THEME: ThemeId = 'graphite';
/** The theme each mode falls back to when only light or dark is asked for. */
export const MODE_DEFAULT: Record<AppearanceMode, ThemeId> = { dark: 'graphite', light: 'light' };

export const THEME_STORAGE_KEY = 'exec.theme';
/** Written alongside the theme so the plain light/dark preference stays readable. */
export const MODE_STORAGE_KEY = 'exec.appearance';

export function isThemeId(value: unknown): value is ThemeId {
  return THEMES.some((theme) => theme.id === value);
}

export function themeMode(id: ThemeId): AppearanceMode {
  return THEMES.find((theme) => theme.id === id)?.mode ?? 'dark';
}

/**
 * The stored theme. Before themes existed only light or dark was stored, so that choice carries
 * over; a stored light choice opens on Exec Light, anything else on the default.
 */
export function readStoredTheme(storage: Pick<Storage, 'getItem'> | undefined, fallback: AppearanceMode): ThemeId {
  const stored = storage?.getItem(THEME_STORAGE_KEY);
  if (isThemeId(stored)) return stored;
  const mode = storage?.getItem(MODE_STORAGE_KEY);
  return MODE_DEFAULT[mode === 'light' || mode === 'dark' ? mode : fallback];
}

export function storeTheme(storage: Pick<Storage, 'setItem'> | undefined, id: ThemeId): void {
  storage?.setItem(THEME_STORAGE_KEY, id);
  storage?.setItem(MODE_STORAGE_KEY, themeMode(id));
}
