/**
 * AppTheme — the value-free runtime adapter shared by every desktop window.
 * It gives Astryx one prebuilt theme context, icon registry, and mode contract;
 * all Vox visual values come from `ui/styles/index.css`, never this component.
 * How it fits: each React root wraps its window here → Astryx sets the shared
 * data attributes/context → index.css maps canonical Vox tokens into Astryx.
 */
import { Theme, type ThemeMode } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';

export interface AppThemeProps {
  children: React.ReactNode;
  mode?: ThemeMode;
}

/** Apply the shared Astryx runtime contract without declaring design values. */
export function AppTheme({ children, mode = 'dark' }: AppThemeProps): React.JSX.Element {
  return (
    <Theme theme={neutralTheme} mode={mode}>
      {children}
    </Theme>
  );
}
