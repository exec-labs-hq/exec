/**
 * AppTheme — the value-free runtime adapter shared by every desktop window.
 * It gives Astryx one prebuilt theme context, icon registry, and mode contract;
 * all Exec visual values come from `ui/styles/index.css`, never this component.
 * How it fits: each React root wraps its window here → Astryx sets the shared
 * data attributes/context → index.css maps canonical Exec tokens into Astryx.
 */
import { LayerProvider } from '@astryxdesign/core/Layer';
import { Theme, type ThemeMode } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_THEME, isThemeId, MODE_DEFAULT, readStoredTheme, storeTheme, THEME_STORAGE_KEY, themeMode,
  type AppearanceMode, type ThemeId,
} from './theme/themes.js';
import { ExecToastBridge, ExecToastModeContext } from './toast.js';

export interface AppThemeProps {
  children: React.ReactNode;
  mode?: ThemeMode;
  /** Disable top-layer toast viewport on tiny non-console surfaces such as the companion pill. */
  withLayers?: boolean;
}

const TOAST_CONFIG = { position: 'bottomEnd' as const, maxVisible: 4, inset: { bottom: 12, end: 12 } };

/** Apply the shared Astryx runtime contract without declaring design values. */
export function AppTheme({ children, mode = 'dark', withLayers = true }: AppThemeProps): React.JSX.Element {
  return (
    <Theme theme={neutralTheme} mode={mode}>
      <ExecToastModeContext.Provider value={withLayers ? 'layered' : 'disabled'}>
        {withLayers ? (
          <LayerProvider toast={TOAST_CONFIG}>
            <ExecToastBridge enabled />
            {children}
          </LayerProvider>
        ) : (
          <>
            <ExecToastBridge enabled={false} />
            {children}
          </>
        )}
      </ExecToastModeContext.Provider>
    </Theme>
  );
}

// --- runtime theme ---------------------------------------------------------
// A theme is a named palette (`theme/themes.ts`, `styles/themes.css`). Light or dark follows from
// the theme, so the existing light/dark controls keep working and pick each mode's default theme.

export type { AppearanceMode, ThemeId } from './theme/themes.js';

interface ThemeModeValue {
  mode: AppearanceMode;
  theme: ThemeId;
  toggle: () => void;
  setMode: (mode: AppearanceMode) => void;
  setTheme: (theme: ThemeId) => void;
}

const ThemeModeContext = createContext<ThemeModeValue | null>(null);

const storage = (): Storage | undefined => (typeof localStorage === 'undefined' ? undefined : localStorage);

/**
 * ThemeProvider — owns the chosen theme, drives Astryx's `data-theme` on <html> via AppTheme and
 * the palette through `data-palette`, and follows a choice made in another Exec window.
 */
export function ThemeProvider({
  children,
  defaultMode = 'dark',
  withLayers = true,
}: {
  children: React.ReactNode;
  defaultMode?: AppearanceMode;
  withLayers?: boolean;
}): React.JSX.Element {
  const [theme, setThemeState] = useState<ThemeId>(() => readStoredTheme(storage(), defaultMode));
  const mode = themeMode(theme);

  useEffect(() => {
    const root = globalThis.document?.documentElement;
    if (!root) return;
    root.dataset.palette = theme;
    return () => { delete root.dataset.palette; };
  }, [theme]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (event: StorageEvent): void => {
      if (event.key === THEME_STORAGE_KEY && isThemeId(event.newValue)) setThemeState(event.newValue);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const setTheme = useCallback((next: ThemeId): void => {
    setThemeState(next);
    storeTheme(storage(), next);
  }, []);

  // Asking for the mode already showing keeps the chosen theme; the other mode opens its default.
  const setMode = useCallback((next: AppearanceMode): void => {
    setThemeState((current) => {
      const chosen = themeMode(current) === next ? current : MODE_DEFAULT[next];
      storeTheme(storage(), chosen);
      return chosen;
    });
  }, []);

  const toggle = useCallback((): void => {
    setThemeState((current) => {
      const chosen = MODE_DEFAULT[themeMode(current) === 'dark' ? 'light' : 'dark'];
      storeTheme(storage(), chosen);
      return chosen;
    });
  }, []);

  const value = useMemo<ThemeModeValue>(
    () => ({ mode, theme, toggle, setMode, setTheme }),
    [mode, theme, toggle, setMode, setTheme],
  );

  return (
    <ThemeModeContext.Provider value={value}>
      <AppTheme mode={mode} withLayers={withLayers}>{children}</AppTheme>
    </ThemeModeContext.Provider>
  );
}

/** Read the current theme and its controls. Safe outside a provider. */
export function useThemeMode(): ThemeModeValue {
  return (
    useContext(ThemeModeContext) ?? {
      mode: 'dark',
      theme: DEFAULT_THEME,
      toggle: () => undefined,
      setMode: () => undefined,
      setTheme: () => undefined,
    }
  );
}
