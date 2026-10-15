import '../../styles/index.css';
import { ThemeProvider } from '../../components/AppTheme.js';
import { ConsoleFallback } from './shell/ConsoleFallback.js';
import { NavigationGuardProvider } from './navigation/public.js';

import { ExecConsoleApp } from './composition/ConsoleApp.js';
import { ConsoleAuthRoot } from './providers/ConsoleAuthRoot.js';
import { StandaloneCanvasApp, parsePopoutPayload } from '../../features/studio/public.js';
import { StandaloneBrowserApp } from '../../features/workspace/browser/public.js';

/** Final provider boundary for the Console grid. Provider order is intentional. */
export function ConsoleEntry(): React.JSX.Element {
  const searchParams = new URLSearchParams(window.location.search);
  const standaloneBrowserUrl = searchParams.get('standalone_browser');
  const standaloneBrowserLabel = searchParams.get('browser_label');

  const standaloneCanvas = parsePopoutPayload(searchParams.get('standalone_canvas'));

  if (standaloneCanvas) {
    return (
      <ThemeProvider>
        <StandaloneCanvasApp payload={standaloneCanvas} />
      </ThemeProvider>
    );
  }

  if (standaloneBrowserUrl !== null && standaloneBrowserLabel) {
    return (
      <ThemeProvider>
        <StandaloneBrowserApp webviewLabel={standaloneBrowserLabel} initialUrl={standaloneBrowserUrl} />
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
