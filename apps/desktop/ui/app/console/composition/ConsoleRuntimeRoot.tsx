import { ConsoleRuntimeFeatures } from './ConsoleRuntimeFeatures.js';
import { useConsoleRootState } from './runtime/useConsoleRootState.js';
import { useConsoleShellRuntime } from './runtime/useConsoleShellRuntime.js';
import { useConsoleWorkspaceRuntime } from './runtime/useConsoleWorkspaceRuntime.js';

/** Establishes only the root shell ports before feature composition begins. */
export function ConsoleRuntimeRoot(): React.JSX.Element {
  const root = useConsoleRootState();
  const workspace = useConsoleWorkspaceRuntime({ root });
  const shell = useConsoleShellRuntime({ root, workspace });
  return <ConsoleRuntimeFeatures root={root} shell={shell} workspace={workspace} />;
}
