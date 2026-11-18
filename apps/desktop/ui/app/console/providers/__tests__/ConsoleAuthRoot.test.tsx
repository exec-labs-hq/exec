import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  authState: 'signed-out' as 'signed-in' | 'signed-out',
  sync: vi.fn(async () => undefined),
  reveal: vi.fn(async () => undefined),
  failed: false,
}));

vi.mock('@clerk/react', () => ({
  Show: ({ when, children }: { when: string; children: ReactNode }) => (!state.failed && when === state.authState ? <>{children}</> : null),
  ClerkFailed: ({ children }: { children: ReactNode }) => (state.failed ? <>{children}</> : null),
}));
vi.mock('../../../../platform/tauri/window.js', () => ({ ensureAndRevealAuthWindow: state.reveal }));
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
  state.reveal.mockReset();
  state.reveal.mockResolvedValue(undefined);
  state.failed = false;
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

test('a signed-out Console asks the shell to show the sign-in window once', async () => {
  await act(async () => {
    root.render(<ConsoleAuthRoot><p>Signed-in app</p></ConsoleAuthRoot>);
  });
  expect(state.reveal).toHaveBeenCalledOnce();
});

test('an unrecoverable Clerk load failure also asks for the sign-in window and renders the signed-out notice', async () => {
  state.authState = 'signed-in';
  state.failed = true;
  await act(async () => {
    root.render(<ConsoleAuthRoot><p>Signed-in app</p></ConsoleAuthRoot>);
  });
  expect(state.reveal).toHaveBeenCalledOnce();
  expect(host.textContent).toContain('Sign in to continue.');
  expect(state.sync).toHaveBeenCalledWith(null);
});

test('a signed-in Console never asks for the sign-in window', async () => {
  state.authState = 'signed-in';
  await act(async () => {
    root.render(<ConsoleAuthRoot><p>Signed-in app</p></ConsoleAuthRoot>);
  });
  expect(state.reveal).not.toHaveBeenCalled();
});

test('a failed request is retried with bounded backoff and then stops', async () => {
  vi.useFakeTimers();
  try {
    state.reveal.mockRejectedValue(new Error('busy'));
    await act(async () => {
      root.render(<ConsoleAuthRoot><p>Signed-in app</p></ConsoleAuthRoot>);
    });
    for (const delay of [1_000, 2_000, 4_000, 8_000]) await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
    expect(state.reveal).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});
