import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { useConsoleWorkspaceRuntime } from '../useConsoleWorkspaceRuntime.js';

const ports = vi.hoisted(() => ({ open: vi.fn(), rails: vi.fn(), split: vi.fn() }));
vi.mock('../../../../../features/workspace/public.js', () => ({
  useTabDetachHost: () => ({ detachTab: async () => undefined, returnTab: async () => undefined }),
  isGenericDetachable: () => false,
  selectActiveWorkspace: () => ({ activeRepository: null, activeThread: null }),
  useWorkspaceTabsRuntime: () => ({ openThreadWorkspace: ports.open }),
  useWorkspaceLayout: () => ({ setWorkspaceRailVisibility: ports.rails, setWorkspaceSplit: ports.split }),
}));
vi.mock('../../../lifecycle/useConsoleReadySignal.js', () => ({ useConsoleReadySignal: () => {} }));
vi.mock('../../../lifecycle/useFullscreenState.js', () => ({ useFullscreenState: () => false }));
vi.mock('../../../shell/useConsoleGridChrome.js', () => ({ useConsoleGridChrome: () => {} }));

test('every worktree open, including the same worktree, restores both rails and clears the old split', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  let runtime!: ReturnType<typeof useConsoleWorkspaceRuntime>;
  function Harness() {
    runtime = useConsoleWorkspaceRuntime({ root: { routeState: { isLive: true }, taskRuntimeState: {} } } as never);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Harness />));
  try {
    const session = { id: 'session', harnessId: 'codex', modelId: null };
    runtime.openThreadWorkspace('thread', true, session);
    runtime.openThreadWorkspace('thread');
    expect(ports.rails).toHaveBeenCalledTimes(2);
    expect(ports.rails).toHaveBeenNthCalledWith(1, { sidebarOpen: true, filesPanelOpen: true });
    expect(ports.rails).toHaveBeenNthCalledWith(2, { sidebarOpen: true, filesPanelOpen: true });
    expect(ports.split).toHaveBeenCalledTimes(2);
    expect(ports.split).toHaveBeenCalledWith(null);
    expect(ports.open).toHaveBeenNthCalledWith(1, 'thread', true, session);
    expect(ports.open).toHaveBeenNthCalledWith(2, 'thread');
  } finally { await act(async () => root.unmount()); }
});
