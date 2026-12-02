import { updateCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { useLastChatAgentAccountScope } from '../../../features/agents/public.js';
import { ArtifactDraftCloseDialog } from '../../../features/artifacts/public.js';
import { useHarnessModelCacheAccountScope } from '../../../features/conversations/public.js';
import { useLiveTailCapture } from '../../../features/conversations/transcript/public.js';
import { useIntelligentUiAccountScope } from '../../../features/intelligent-ui/public.js';
import { StudioWorkspaceProvider } from '../../../features/studio/public.js';
import { ConsoleRuntimeFeatures } from './ConsoleRuntimeFeatures.js';
import { useConsoleRootState } from './runtime/useConsoleRootState.js';
import { useConsoleShellRuntime } from './runtime/useConsoleShellRuntime.js';
import { useConsoleWorkspaceRuntime } from './runtime/useConsoleWorkspaceRuntime.js';

/** Establishes only the root shell ports before feature composition begins. */
export function ConsoleRuntimeRoot(): React.JSX.Element {
  const root = useConsoleRootState();
  const workspace = useConsoleWorkspaceRuntime({ root });
  const accountKey = root.currentUser?.id ?? 'signed-out';
  const lifetimeKey = JSON.stringify([accountKey, workspace.activeThreadId]);
  useLastChatAgentAccountScope(root.currentUser?.id ?? null);
  useHarnessModelCacheAccountScope(root.currentUser?.id ?? null);
  useLiveTailCapture(accountKey);
  useIntelligentUiAccountScope(accountKey);
  return (
    <StudioWorkspaceProvider
      tabs={workspace.workspaceTabs.tabs.filter((tab): tab is CanvasWorkspaceTab => tab.kind === 'canvas')}
      accountKey={accountKey}
      lifetimeKey={lifetimeKey}
      onTabChange={({ tabId, ...change }) => workspace.setWorkspaceTabs((current) => updateCanvasTab(current, tabId, change))}
    >
      <ConsoleRuntimeContent root={root} workspace={workspace} />
      <ArtifactDraftCloseDialog />
    </StudioWorkspaceProvider>
  );
}

// Navigation reads Studio's composed guard from inside its provider.
function ConsoleRuntimeContent({ root, workspace }: {
  root: ReturnType<typeof useConsoleRootState>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}): React.JSX.Element {
  const shell = useConsoleShellRuntime({ root, workspace });
  return <ConsoleRuntimeFeatures root={root} shell={shell} workspace={workspace} />;
}
