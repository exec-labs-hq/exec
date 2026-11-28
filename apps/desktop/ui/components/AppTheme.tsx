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

// --- runtime light/dark toggle ----------------------------------------------
// The switcher only needs a binary choice; 'system' stays out of the toggle so
// the button's icon always maps to one concrete, honest state.

/** The two user-toggleable appearances. */
export type AppearanceMode = 'light' | 'dark';

interface ThemeModeValue {
  mode: AppearanceMode;
  toggle: () => void;
  setMode: (mode: AppearanceMode) => void;
}

const ThemeModeContext = createContext<ThemeModeValue | null>(null);

const STORAGE_KEY = 'exec.appearance';

function readStoredMode(fallback: AppearanceMode): AppearanceMode {
  if (typeof localStorage === 'undefined') return fallback;
  const stored = localStorage.getItem(STORAGE_KEY);
  return stored === 'light' || stored === 'dark' ? stored : fallback;
}

/**
 * ThemeProvider — owns the appearance state, drives Astryx's `data-theme` on
 * <html> via AppTheme, and exposes a toggle to any descendant control.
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
  const [mode, setModeState] = useState<AppearanceMode>(() => readStoredMode(defaultMode));

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== STORAGE_KEY) return;
      if (event.newValue === 'light' || event.newValue === 'dark') setModeState(event.newValue);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const setMode = useCallback((next: AppearanceMode): void => {
    setModeState(next);
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, next);
  }, []);

  const toggle = useCallback((): void => {
    setModeState((current) => {
      const next = current === 'dark' ? 'light' : 'dark';
      if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, next);
      return next;
    });
  }, []);

  const value = useMemo<ThemeModeValue>(() => ({ mode, toggle, setMode }), [mode, toggle, setMode]);

  return (
    <ThemeModeContext.Provider value={value}>
      <AppTheme mode={mode} withLayers={withLayers}>{children}</AppTheme>
    </ThemeModeContext.Provider>
  );
}

/** Read the current appearance and its controls. Safe outside a provider. */
export function useThemeMode(): ThemeModeValue {
  return (
    useContext(ThemeModeContext) ?? {
      mode: 'dark',
      toggle: () => undefined,
      setMode: () => undefined,
    }
  );
}
