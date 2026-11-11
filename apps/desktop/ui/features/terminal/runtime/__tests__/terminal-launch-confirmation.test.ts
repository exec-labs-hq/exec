import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PROMPT_START_TIMEOUT_MS } from '../../model/terminal-delivery.js';
import { TerminalSessionOwner } from '../session-owner/TerminalSessionOwner.js';
import { confirmTerminalLaunch } from '../terminalPromptDelivery.js';

const native = vi.hoisted(() => ({ owner: null as TerminalSessionOwner | null, unsubscribed: vi.fn() }));
vi.mock('../../../../platform/tauri/terminal/pty.js', () => ({ ptyWrite: vi.fn(), ptyWriteAgentPrompt: vi.fn() }));
vi.mock('../terminalRuntime.js', () => ({
  terminalOwner: {
    snapshot: (thread: string, slot: string) => native.owner!.snapshot(thread, slot),
    subscribe: (listener: () => void) => {
      const stop = native.owner!.subscribe(listener);
      return () => { stop(); native.unsubscribed(); };
    },
  },
  terminalScreenText: () => '',
}));

beforeEach(() => { vi.useFakeTimers(); native.unsubscribed.mockClear(); });
afterEach(() => { vi.useRealTimers(); native.owner = null; });

test('launch confirmation waits for native start acceptance and releases its timer/subscription', async () => {
  let accept!: () => void;
  const owner = new TerminalSessionOwner({
    start: () => new Promise<void>(resolve => { accept = resolve; }), close: async () => undefined,
  }, () => 'wire');
  native.owner = owner;
  owner.retain('t', 's', '/worktree');
  const starting = owner.reveal('t', 's', '/worktree');
  await vi.advanceTimersByTimeAsync(0);
  let confirmed = false;
  const confirmation = confirmTerminalLaunch('t', 's', 'AGY').then(() => { confirmed = true; });
  await vi.advanceTimersByTimeAsync(500);
  expect(confirmed).toBe(false);
  accept(); await starting; await confirmation;
  expect(confirmed).toBe(true);
  expect(native.unsubscribed).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

test('failed native launch never becomes a successful terminal handoff', async () => {
  const owner = new TerminalSessionOwner({ start: async () => { throw new Error('start failed'); }, close: async () => undefined }, () => 'wire');
  native.owner = owner;
  owner.retain('t', 's', '/worktree');
  await owner.reveal('t', 's', '/worktree');
  await expect(confirmTerminalLaunch('t', 's', 'AGY')).rejects.toThrow('AGY could not be started.');
  expect(vi.getTimerCount()).toBe(0);
});

test('a launch that never becomes live fails after the bounded wait and unsubscribes', async () => {
  const owner = new TerminalSessionOwner({ start: async () => undefined, close: async () => undefined }, () => 'wire');
  native.owner = owner;
  owner.retain('t', 's', '/worktree');
  const rejected = expect(confirmTerminalLaunch('t', 's', 'AGY')).rejects.toThrow('AGY could not be started.');
  await vi.advanceTimersByTimeAsync(PROMPT_START_TIMEOUT_MS);
  await rejected;
  expect(native.unsubscribed).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
