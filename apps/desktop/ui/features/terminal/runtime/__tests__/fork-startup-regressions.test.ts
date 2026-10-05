import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TerminalSessionOwner } from '../session-owner/TerminalSessionOwner.js';
import { sendTerminalPrompt } from '../terminalPromptDelivery.js';

const bridge = vi.hoisted(() => ({ owner: null as TerminalSessionOwner | null, screen: '', write: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../../../platform/tauri/terminal/pty.js', () => ({ ptyWrite: bridge.write, ptyWriteAgentPrompt: bridge.write }));
vi.mock('../terminalRuntime.js', () => ({
  terminalOwner: {
    snapshot: (thread: string, slot: string) => bridge.owner!.snapshot(thread, slot),
    subscribe: (listener: () => void) => bridge.owner!.subscribe(listener),
    outputProgress: (thread: string, slot: string) => bridge.owner!.outputProgress(thread, slot),
  },
  terminalScreenText: () => bridge.screen,
}));

beforeEach(() => { vi.useFakeTimers(); bridge.screen = ''; bridge.write.mockClear(); });
afterEach(() => { vi.useRealTimers(); bridge.owner = null; });

it('waits for a valid native start that takes longer than 15 seconds', async () => {
  let started!: () => void;
  const owner = new TerminalSessionOwner({
    start: async (call) => { await new Promise<void>((resolve) => { started = resolve; }); call.onData(new Uint8Array([1])); },
    close: async () => {},
  }, () => 'wire');
  bridge.owner = owner;
  owner.retain('t', 's', '/tmp');
  const launch = owner.reveal('t', 's', '/tmp');
  await vi.advanceTimersByTimeAsync(0);
  let error: unknown;
  const delivery = sendTerminalPrompt('t', 's', 'Antigravity', 'Read /history.md', false).catch((reason) => { error = reason; });
  await vi.advanceTimersByTimeAsync(16_000);
  started(); await launch;
  await vi.advanceTimersByTimeAsync(1_000); await delivery;
  expect(error).toBeUndefined();
  expect(bridge.write).toHaveBeenCalledWith('wire', 'Read /history.md');
});

it.each([false, true])('does not type history into an unanswered startup dialog after timeout (submit=%s)', async (submit) => {
  const owner = new TerminalSessionOwner({ start: async (call) => { call.onData(new Uint8Array([1])); }, close: async () => {} }, () => 'wire');
  bridge.owner = owner;
  owner.retain('t', 's', '/tmp'); await owner.reveal('t', 's', '/tmp');
  bridge.screen = 'Do you trust this folder?';
  let error: unknown;
  const delivery = sendTerminalPrompt('t', 's', 'Agent', 'Read /history.md', submit).catch((reason) => { error = reason; });
  await vi.advanceTimersByTimeAsync(125_000); await delivery;
  expect(error).toBeInstanceOf(Error);
  expect(bridge.write).not.toHaveBeenCalled();
});

it('reports a failed terminal start immediately without asking to start it again', async () => {
  const owner = new TerminalSessionOwner({ start: async () => { throw new Error('native launch failed'); }, close: async () => {} }, () => 'wire');
  bridge.owner = owner;
  owner.retain('t', 's', '/tmp'); await owner.reveal('t', 's', '/tmp');
  let error: unknown;
  const delivery = sendTerminalPrompt('t', 's', 'Antigravity', 'Read /history.md', false).catch((reason) => { error = reason; });
  await vi.advanceTimersByTimeAsync(0);
  expect(error).toEqual(new Error('Antigravity stopped before it received that message.'));
  await delivery;
  expect(bridge.write).not.toHaveBeenCalled();
});
