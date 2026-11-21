import '../../styles/index.css';
import { ThemeProvider } from '../../components/AppTheme.js';
import { LazySurfaceBoundary, PaneLoadingFallback, lazyWithRetry } from '../../components/LazySurface.js';
import { ConsoleFallback } from './shell/ConsoleFallback.js';
import { NavigationGuardProvider } from './navigation/public.js';

import { ExecConsoleApp } from './composition/ConsoleApp.js';
import { ConsoleAuthRoot } from './providers/ConsoleAuthRoot.js';
import { parseTabWindowPayload } from '../../features/workspace/tab-window-payload-public.js';
import { parsePlayerPopoutPayload, parsePopoutPayload } from '../../features/studio/popout-public.js';

const StandaloneCanvasApp = lazyWithRetry(async () => ({
  default: (await import('../../features/studio/standalone-canvas-public.js')).StandaloneCanvasApp,
}));

const StandalonePlayerApp = lazyWithRetry(async () => ({
  default: (await import('../../features/studio/timeline/player-popout-public.js')).PlayerPopoutWindow,
}));

const StandaloneTabApp = lazyWithRetry(async () => ({
  default: (await import('../../features/workspace/standalone-tab-public.js')).StandaloneTabApp,
}));

const StandaloneBrowserApp = lazyWithRetry(async () => ({
  default: (await import('../../features/workspace/browser/standalone-public.js')).StandaloneBrowserApp,
}));

/** Final provider boundary for the Console grid. Provider order is intentional. */
export function ConsoleEntry(): React.JSX.Element {
  const searchParams = new URLSearchParams(window.location.search);
  const standaloneBrowserUrl = searchParams.get('standalone_browser');
  const standaloneBrowserLabel = searchParams.get('browser_label');

  const standalonePlayer = parsePlayerPopoutPayload(
    searchParams.get('standalone_player') ?? searchParams.get('standalone_canvas'),
  );
  if (standalonePlayer) {
    return (
      <ThemeProvider>
        <LazySurfaceBoundary fallback={<PaneLoadingFallback label="Loading player" />}>
          <StandalonePlayerApp payload={standalonePlayer} />
        </LazySurfaceBoundary>
      </ThemeProvider>
    );
  }

  const standaloneTab = parseTabWindowPayload(searchParams.get('standalone_tab'));
  if (standaloneTab) {
    return (
      <ThemeProvider>
        <LazySurfaceBoundary fallback={<PaneLoadingFallback label="Loading tab" />}>
          <StandaloneTabApp stashKey={standaloneTab.key} />
        </LazySurfaceBoundary>
      </ThemeProvider>
    );
  }

  const standaloneCanvas = parsePopoutPayload(searchParams.get('standalone_canvas'));

  if (standaloneCanvas) {
    return (
      <ThemeProvider>
        <LazySurfaceBoundary fallback={<PaneLoadingFallback label="Loading canvas" visuallyHidden />}>
          <StandaloneCanvasApp payload={standaloneCanvas} />
        </LazySurfaceBoundary>
      </ThemeProvider>
    );
  }

  if (standaloneBrowserUrl !== null && standaloneBrowserLabel) {
    return (
      <ThemeProvider>
        <LazySurfaceBoundary fallback={<PaneLoadingFallback label="Loading browser" />}>
          <StandaloneBrowserApp webviewLabel={standaloneBrowserLabel} initialUrl={standaloneBrowserUrl} />
        </LazySurfaceBoundary>
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider>
      <ConsoleFallback>
        <NavigationGuardProvider>
          <ConsoleAuthRoot>
            <ExecConsoleApp />
          </ConsoleAuthRoot>
        </NavigationGuardProvider>
      </ConsoleFallback>
    </ThemeProvider>
  );
}
