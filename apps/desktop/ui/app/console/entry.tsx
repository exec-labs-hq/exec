import '../../styles/index.css';
import { ThemeProvider } from '../../components/AppTheme.js';
import { ConsoleFallback } from './shell/ConsoleFallback.js';
import { NavigationGuardProvider } from './navigation/public.js';

import { ExecConsoleApp } from './composition/ConsoleApp.js';
import { ConsoleAuthRoot } from './providers/ConsoleAuthRoot.js';

/** Final provider boundary for the Console grid. Provider order is intentional. */
export function ConsoleEntry(): React.JSX.Element {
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
