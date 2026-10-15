import { act, useContext, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { NavigationGuardContext } from '../../../../components/navigation-guard/public.js';
import { ConsoleRuntimeRoot } from '../ConsoleRuntimeRoot.js';

const ports = vi.hoisted(() => ({ outer: vi.fn(), composed: vi.fn(), shellConfirm: null as (() => Promise<boolean>) | null }));
vi.mock('../runtime/useConsoleRootState.js', () => ({ useConsoleRootState: () => ({ currentUser: { id: 'opaque-account' } }) }));
vi.mock('../runtime/useConsoleWorkspaceRuntime.js', () => ({ useConsoleWorkspaceRuntime: () => ({
  activeThreadId: 'thread', workspaceTabs: { tabs: [], activeId: '' }, setWorkspaceTabs: vi.fn(),
}) }));
vi.mock('../runtime/useConsoleShellRuntime.js', () => ({ useConsoleShellRuntime: () => {
  ports.shellConfirm = useContext(NavigationGuardContext)!.confirmLeave;
  return {};
} }));
vi.mock('../ConsoleRuntimeFeatures.js', () => ({ ConsoleRuntimeFeatures: () => null }));
vi.mock('../../../../features/studio/public.js', () => ({
  StudioWorkspaceProvider: ({ children }: { children: ReactNode }) => (
    <NavigationGuardContext.Provider value={{ registerLeaveGuard: vi.fn(), confirmLeave: ports.composed }}>
      {children}
    </NavigationGuardContext.Provider>
  ),
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks(); ports.shellConfirm = null;
  ports.outer.mockResolvedValue(true); ports.composed.mockResolvedValue(false);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('Console navigation obtains the composed Canvas drain guard from inside its provider', async () => {
  await act(async () => root.render(
    <NavigationGuardContext.Provider value={{ registerLeaveGuard: vi.fn(), confirmLeave: ports.outer }}>
      <ConsoleRuntimeRoot />
    </NavigationGuardContext.Provider>,
  ));
  expect(ports.shellConfirm).toBe(ports.composed);
  expect(await ports.shellConfirm!()).toBe(false);
  expect(ports.composed).toHaveBeenCalledOnce();
  expect(ports.outer).not.toHaveBeenCalled();
});
