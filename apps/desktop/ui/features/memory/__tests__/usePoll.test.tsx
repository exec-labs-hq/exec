import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePoll } from '../runtime/usePoll.js';

let host: HTMLDivElement;
let root: Root;
let hidden = false;

function Probe({ tick, intervalMs }: { tick: (signal: AbortSignal) => Promise<void>; intervalMs: number | null }) {
  usePoll(tick, intervalMs);
  return null;
}

const mount = (tick: (signal: AbortSignal) => Promise<void>, intervalMs: number | null = 1_000) =>
  act(async () => root.render(<Probe tick={tick} intervalMs={intervalMs} />));
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('usePoll', () => {
  it('asks again after each interval', async () => {
    const tick = vi.fn().mockResolvedValue(undefined);
    await mount(tick);
    expect(tick).not.toHaveBeenCalled();
    await advance(1_000);
    expect(tick).toHaveBeenCalledTimes(1);
    await advance(2_000);
    expect(tick).toHaveBeenCalledTimes(3);
  });

  it('never starts a tick while the previous one is still running', async () => {
    let finish!: () => void;
    const tick = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    await mount(tick);
    await advance(5_000);
    expect(tick).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    await advance(1_000);
    expect(tick).toHaveBeenCalledTimes(2);
  });

  it('stops when the interval becomes null', async () => {
    const tick = vi.fn().mockResolvedValue(undefined);
    await mount(tick);
    await mount(tick, null);
    await advance(10_000);
    expect(tick).not.toHaveBeenCalled();
  });

  it('waits while the window is hidden and carries on when it is shown', async () => {
    const tick = vi.fn().mockResolvedValue(undefined);
    hidden = true;
    await mount(tick);
    await advance(5_000);
    expect(tick).not.toHaveBeenCalled();
    hidden = false;
    await advance(1_000);
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('backs off after a failure and returns to the normal pace after a success', async () => {
    const tick = vi.fn().mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down')).mockResolvedValue(undefined);
    await mount(tick);
    await advance(1_000);
    expect(tick).toHaveBeenCalledTimes(1);
    await advance(1_999);
    expect(tick).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(tick).toHaveBeenCalledTimes(2);
    await advance(4_000);
    expect(tick).toHaveBeenCalledTimes(3);
    await advance(1_000);
    expect(tick).toHaveBeenCalledTimes(4);
  });

  it('aborts the running tick when polling stops', async () => {
    let signal!: AbortSignal;
    const tick = vi.fn((given: AbortSignal) => { signal = given; return new Promise<void>(() => undefined); });
    await mount(tick);
    await advance(1_000);
    expect(signal.aborted).toBe(false);
    await act(async () => root.unmount());
    expect(signal.aborted).toBe(true);
    root = createRoot(host);
  });
});
