import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { AgentToolCapacity } from '../../../../../platform/tauri/agent-tool-capacity.js';
import { useAgentToolCapacity, type AgentToolCapacitySnapshot } from '../useAgentToolCapacity.js';

const mocks = vi.hoisted(() => ({
  browser: vi.fn<() => Promise<AgentToolCapacity | null>>(),
  computer: vi.fn<() => Promise<AgentToolCapacity | null>>(),
  browserOpened: null as null | (() => void),
  browserClosed: null as null | (() => void),
  browserReleased: null as null | (() => void),
}));

vi.mock('../../../../../platform/tauri/browser.js', () => ({
  browserAgentCapacity: mocks.browser,
  onAgentBrowserTabOpened: vi.fn((handler: () => void) => {
    mocks.browserOpened = handler;
    return Promise.resolve(() => { if (mocks.browserOpened === handler) mocks.browserOpened = null; });
  }),
  onAgentBrowserTabClosed: vi.fn((handler: () => void) => {
    mocks.browserClosed = handler;
    return Promise.resolve(() => { if (mocks.browserClosed === handler) mocks.browserClosed = null; });
  }),
  onAgentBrowserTabReleased: vi.fn((handler: () => void) => {
    mocks.browserReleased = handler;
    return Promise.resolve(() => { if (mocks.browserReleased === handler) mocks.browserReleased = null; });
  }),
}));
vi.mock('../../../../../platform/tauri/computer.js', () => ({ computerAgentCapacity: mocks.computer }));

let latest: AgentToolCapacitySnapshot | null = null;
let host: HTMLDivElement;
let root: Root;

function Harness(): null {
  const snapshot = useAgentToolCapacity();
  useEffect(() => { latest = snapshot; }, [snapshot]);
  return null;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve: (value) => resolve(value) };
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('useAgentToolCapacity', () => {
  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    latest = null;
    vi.useFakeTimers();
    mocks.browser.mockReset();
    mocks.computer.mockReset();
    mocks.browserOpened = null;
    mocks.browserClosed = null;
    mocks.browserReleased = null;
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  test('publishes aggregate counts from the native read-only commands', async () => {
    mocks.browser.mockResolvedValue({ active: 3, limit: 24 });
    mocks.computer.mockResolvedValue({ active: 1, limit: 1 });

    await act(async () => {
      root.render(<Harness />);
      await settle();
    });

    expect(latest).toEqual({ browser: { active: 3, limit: 24 }, computer: { active: 1, limit: 1 } });
  });

  test('does not queue a recovery read while the preceding host call is unresolved', async () => {
    const browser = deferred<AgentToolCapacity | null>();
    const computer = deferred<AgentToolCapacity | null>();
    mocks.browser.mockReturnValue(browser.promise);
    mocks.computer.mockReturnValue(computer.promise);

    await act(async () => root.render(<Harness />));
    await act(async () => { vi.advanceTimersByTime(60_000); });

    expect(mocks.browser).toHaveBeenCalledTimes(1);
    expect(mocks.computer).toHaveBeenCalledTimes(1);

    browser.resolve({ active: 0, limit: 24 });
    computer.resolve({ active: 0, limit: 1 });
    await act(settle);

    await act(async () => { vi.advanceTimersByTime(15_000); });
    expect(mocks.browser).toHaveBeenCalledTimes(2);
    expect(mocks.computer).toHaveBeenCalledTimes(2);
  });

  test('refreshes browser capacity after an agent tab lifecycle event', async () => {
    mocks.browser
      .mockResolvedValueOnce({ active: 3, limit: 24 })
      .mockResolvedValueOnce({ active: 4, limit: 24 });
    mocks.computer.mockResolvedValue({ active: 0, limit: 1 });

    await act(async () => {
      root.render(<Harness />);
      await settle();
    });
    await act(async () => {
      mocks.browserOpened?.();
      await settle();
    });

    expect(mocks.browser).toHaveBeenCalledTimes(2);
    expect(latest?.browser).toEqual({ active: 4, limit: 24 });
  });

  test('coalesces lifecycle invalidations while a browser capacity read is in flight', async () => {
    const browser = deferred<AgentToolCapacity | null>();
    mocks.browser.mockReturnValue(browser.promise);
    mocks.computer.mockResolvedValue({ active: 0, limit: 1 });

    await act(async () => {
      root.render(<Harness />);
      await settle();
    });
    await act(async () => {
      mocks.browserOpened?.();
      mocks.browserClosed?.();
      mocks.browserReleased?.();
    });
    expect(mocks.browser).toHaveBeenCalledTimes(1);

    browser.resolve({ active: 1, limit: 24 });
    await act(settle);

    expect(mocks.browser).toHaveBeenCalledTimes(2);
  });

  test('removes only a failed capacity reading instead of retaining stale availability', async () => {
    mocks.browser
      .mockResolvedValueOnce({ active: 1, limit: 24 })
      .mockRejectedValueOnce(new Error('unavailable'));
    mocks.computer.mockResolvedValue({ active: 1, limit: 1 });

    await act(async () => {
      root.render(<Harness />);
      await settle();
    });
    await act(async () => {
      vi.advanceTimersByTime(15_000);
      await settle();
    });

    expect(latest).toEqual({ browser: null, computer: { active: 1, limit: 1 } });
  });
});
