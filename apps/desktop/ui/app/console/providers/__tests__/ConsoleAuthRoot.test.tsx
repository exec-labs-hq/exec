import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  authState: 'signed-out' as 'signed-in' | 'signed-out',
  sync: vi.fn(async () => undefined),
  reveal: vi.fn(async () => undefined),
  syncOssSession: vi.fn(async () => ({ authEpoch: 1, becameSignedIn: true })),
  ossProvidersGet: vi.fn(async () => ({ ossMode: false })),
  publishedUserIds: [] as Array<string | null>,
  gateOpenWhenPublished: false,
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
vi.mock('../NativeSessionGate.js', () => ({
  NativeSessionGate: ({ publishedUserId, children }: { publishedUserId: string | null; children: ReactNode }) => {
    state.publishedUserIds.push(publishedUserId);
    if (state.gateOpenWhenPublished && publishedUserId !== 'user_osslocal') return null;
    return <>{children}</>;
  },
}));
vi.mock('../../../providers/ClerkSessionBridge.js', () => ({ ClerkSessionBridge: () => null }));
vi.mock('../../../providers/TauriClerkProvider.js', () => ({ TauriClerkProvider: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('../ReloadOnAuthSessionChange.js', () => ({ ReloadOnAuthSessionChange: () => null }));
vi.mock('../../../../platform/oss/oss-providers.js', () => ({
  syncOssSession: state.syncOssSession,
  ossProvidersGet: state.ossProvidersGet,
}));
import { ConsoleAuthRoot } from '../ConsoleAuthRoot.js';
import { setLogTransportForTests, type ForwardedEvent } from '../../../../platform/logging/transport.js';
import { setOssModeForTests } from '../../../../platform/oss/oss-mode.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubEnv('VITE_CLERK_PUBLISHABLE_KEY', 'pk_test_123');
  state.authState = 'signed-out';
  state.sync.mockClear();
  state.reveal.mockReset();
  state.reveal.mockResolvedValue(undefined);
  state.syncOssSession.mockReset();
  state.syncOssSession.mockResolvedValue({ authEpoch: 1, becameSignedIn: true });
  state.ossProvidersGet.mockReset();
  state.ossProvidersGet.mockResolvedValue({ ossMode: false });
  state.publishedUserIds = [];
  state.gateOpenWhenPublished = false;
  state.failed = false;
  setOssModeForTests(null);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setOssModeForTests(null);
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

test('OSS mode boots without VITE_CLERK_PUBLISHABLE_KEY, syncs native OSS session, and publishes user_osslocal', async () => {
  vi.stubEnv('VITE_CLERK_PUBLISHABLE_KEY', '');
  vi.stubEnv('VITE_EXEC_OSS_MODE', 'true');
  state.gateOpenWhenPublished = true;

  await act(async () => {
    root.render(<ConsoleAuthRoot><p>Signed-in app</p></ConsoleAuthRoot>);
  });

  expect(state.syncOssSession).toHaveBeenCalledOnce();
  expect(state.publishedUserIds).toContain('user_osslocal');
  expect(host.textContent).toContain('Signed-in app');
  expect(state.reveal).not.toHaveBeenCalled();
  expect(state.sync).not.toHaveBeenCalled();
});

test('OSS mode retries transient syncOssSession startup race with structured logs and never leaks raw error text', async () => {
  vi.useFakeTimers();
  const forwarded: ForwardedEvent[] = [];
  const restoreLogs = setLogTransportForTests((event) => forwarded.push(event));
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    vi.stubEnv('VITE_CLERK_PUBLISHABLE_KEY', '');
    setOssModeForTests(true);
    state.gateOpenWhenPublished = true;
    state.syncOssSession
      .mockRejectedValueOnce(new Error('secret_token_should_not_leak'))
      .mockResolvedValueOnce({ authEpoch: 2, becameSignedIn: true });

    await act(async () => {
      root.render(<ConsoleAuthRoot><p>Signed-in app</p></ConsoleAuthRoot>);
    });
    expect(host.textContent).toBe('');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(state.syncOssSession).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('Signed-in app');
    expect(forwarded.some((entry) => entry.component === 'auth' && entry.level === 'warn')).toBe(true);
    expect(JSON.stringify(forwarded)).not.toContain('secret_token_should_not_leak');
  } finally {
    warnSpy.mockRestore();
    restoreLogs();
    vi.useRealTimers();
  }
});

test('OSS startup that never completes says so instead of leaving a blank window', async () => {
  vi.useFakeTimers();
  try {
    vi.stubEnv('VITE_CLERK_PUBLISHABLE_KEY', '');
    setOssModeForTests(true);
    state.gateOpenWhenPublished = true;
    state.syncOssSession.mockRejectedValue(new Error('local setup unavailable'));

    await act(async () => {
      root.render(<ConsoleAuthRoot><p>Signed-in app</p></ConsoleAuthRoot>);
    });
    expect(host.querySelector('[data-testid="oss-startup-notice"]')).toBeNull();

    for (const delay of [250, 500, 1_000, 2_000, 4_000]) {
      await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
    }

    expect(state.syncOssSession).toHaveBeenCalledTimes(6);
    const notice = host.querySelector('[data-testid="oss-startup-notice"]');
    expect(notice?.textContent).toContain("Exec couldn't finish starting");
    expect(document.body.textContent).toContain('Restart Exec');
    expect(host.textContent).not.toContain('Signed-in app');
  } finally {
    vi.useRealTimers();
  }
});

test('a shell that refuses the OSS session is a settings mismatch, shown at once without retries', async () => {
  vi.stubEnv('VITE_CLERK_PUBLISHABLE_KEY', '');
  setOssModeForTests(true);
  state.syncOssSession.mockRejectedValue({ code: 'forbidden', message: 'This action is unavailable here.' });

  await act(async () => {
    root.render(<ConsoleAuthRoot><p>Signed-in app</p></ConsoleAuthRoot>);
  });

  expect(state.syncOssSession).toHaveBeenCalledOnce();
  expect(host.querySelector('[data-testid="oss-startup-notice"]')?.textContent).toContain('mismatched settings');
});

test('a cloud-built window next to a self-hosted shell reports the mismatch instead of a sign-in loop', async () => {
  setOssModeForTests(false);
  state.ossProvidersGet.mockResolvedValue({ ossMode: true });

  await act(async () => {
    root.render(<ConsoleAuthRoot><p>Signed-in app</p></ConsoleAuthRoot>);
  });

  expect(host.querySelector('[data-testid="oss-startup-notice"]')?.textContent).toContain('mismatched settings');
  expect(host.textContent).not.toContain('Signed-in app');
});

test('a cloud window whose shell is also cloud, or cannot answer, behaves exactly as before', async () => {
  setOssModeForTests(false);
  for (const answer of [{ ossMode: false }, null]) {
    state.ossProvidersGet.mockReset();
    if (answer === null) state.ossProvidersGet.mockRejectedValue(new Error('no shell'));
    else state.ossProvidersGet.mockResolvedValue(answer);
    state.authState = 'signed-in';
    await act(async () => {
      root.render(<ConsoleAuthRoot><p>Signed-in app</p></ConsoleAuthRoot>);
    });
    expect(host.textContent).toContain('Signed-in app');
    expect(host.querySelector('[data-testid="oss-startup-notice"]')).toBeNull();
    await act(async () => { root.render(<></>); });
  }
});
