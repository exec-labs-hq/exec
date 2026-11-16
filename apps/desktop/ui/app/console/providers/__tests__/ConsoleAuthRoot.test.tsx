import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  authState: 'signed-out' as 'signed-in' | 'signed-out',
  sync: vi.fn(async () => undefined),
}));

vi.mock('@clerk/react', () => ({
  Show: ({ when, children }: { when: string; children: ReactNode }) => (when === state.authState ? <>{children}</> : null),
}));
vi.mock('../../../../platform/tauri/companion.js', () => ({ companionSync: state.sync }));
vi.mock('../../../../features/orchestration/public.js', () => ({ OrchestrationProvider: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('../../../../features/notifications/public.js', () => ({ NotificationProvider: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('../AccountLoopsBoundary.js', () => ({ AccountLoopsBoundary: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('../../../../organization/index.js', () => ({
  OrganizationProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  OrganizationGate: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../providers/ClerkSessionBridge.js', () => ({ ClerkSessionBridge: () => null }));
vi.mock('../../../providers/TauriClerkProvider.js', () => ({ TauriClerkProvider: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('../ReloadOnAuthSessionChange.js', () => ({ ReloadOnAuthSessionChange: () => null }));

import { ConsoleAuthRoot } from '../ConsoleAuthRoot.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubEnv('VITE_CLERK_PUBLISHABLE_KEY', 'pk_test_123');
  state.authState = 'signed-out';
  state.sync.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllEnvs();
});

test('rendering signed-out hides and resets the companion widget', async () => {
  await act(async () => {
    root.render(<ConsoleAuthRoot><p>Signed-in app</p></ConsoleAuthRoot>);
  });
  expect(host.textContent).toContain('Sign in to continue.');
  expect(state.sync).toHaveBeenCalledWith(null);
});
