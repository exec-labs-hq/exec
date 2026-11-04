import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useConversationSwarm } from '../useConversationSwarm.js';

const native = vi.hoisted(() => ({ enabled: false, loseReply: false, readFails: false, reads: 0, writes: [] as boolean[],
  hold: false, release: null as ((value: { enabled: boolean }) => void) | null }));
vi.mock('../../api/swarm.js', () => ({
  orchestrationGetSwarm: async () => {
    native.reads += 1;
    if (native.readFails) throw new Error('Read unavailable');
    return { enabled: native.enabled };
  },
  orchestrationSetSwarm: async (_id: string, enabled: boolean) => {
    native.writes.push(enabled);
    native.enabled = enabled;
    if (native.loseReply) throw new Error('Reply lost after commit');
    if (native.hold) return new Promise<{ enabled: boolean }>(resolve => { native.release = resolve; });
    return { enabled };
  },
}));

let root: Root;
let latest: ReturnType<typeof useConversationSwarm>;
function Probe({ id }: { id: string | null }) { latest = useConversationSwarm(id, "account-a"); return null; }
const show = async (id: string | null) => { await act(async () => root.render(<Probe id={id} />)); };
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  Object.assign(native, { enabled: false, loseReply: false, readFails: false, reads: 0, writes: [], hold: false, release: null });
  root = createRoot(document.createElement('div'));
});
afterEach(async () => { await act(async () => root.unmount()); });

test('Home writes OFF into the same prepared chat after an ON commit loses its reply', async () => {
  await show(null);
  await act(async () => latest.onChange(true));
  native.loseReply = true;
  await act(async () => { await expect(latest.applyToSession('prepared')).rejects.toThrow(); });
  expect(native.enabled).toBe(true);
  await act(async () => latest.onChange(false));
  native.loseReply = false;
  await act(async () => latest.applyToSession('prepared'));
  expect(native.enabled).toBe(false);
  expect(native.writes).toEqual([true, false]);
});

test.each([true, false])('a committed live %s flip with a lost reply is authoritatively reread once', async (desired) => {
  native.enabled = !desired;
  await show('existing');
  native.loseReply = true;
  await act(async () => latest.onChange(desired));
  expect(native.reads).toBe(2);
  expect(latest.enabled).toBe(desired);
  expect(latest.error).toBeNull();
  expect(latest.disabledReason).toBeNull();
});

test('an unavailable reconciliation marks the write unknown until an explicit successful reread', async () => {
  await show('existing');
  native.loseReply = true; native.readFails = true;
  await act(async () => latest.onChange(true));
  expect(native.enabled).toBe(true);
  expect(latest.disabledReason).toBe('Your Swarm choice could not be confirmed. Try again.');
  expect(latest.error).not.toBe('Your choice was not saved. Try again.');
  expect(native.reads).toBe(2);
  await act(async () => latest.onChange(false));
  expect(native.writes).toEqual([true]);
  native.readFails = false;
  await act(async () => latest.refreshAvailability());
  expect(native.reads).toBe(3);
  expect(latest.enabled).toBe(true);
  expect(latest.error).toBeNull();
  expect(latest.disabledReason).toBeNull();
});

test('a captured Home apply from a canceled lifetime cannot authorize a later send', async () => {
  await show(null);
  await act(async () => latest.onChange(true));
  const apply = latest.applyToSession;
  await show('another-chat');
  await expect(apply('prepared')).rejects.toThrow();
  expect(native.writes).toEqual([]);
});

test.each(['during-save', 'before-save'] as const)('an exact null-to-ready handoff %s retires only its accepted draft', async (handoff) => {
  await show(null);
  await act(async () => latest.onChange(true));
  const apply = latest.applyToSession; const accept = latest.onSessionAccepted;
  native.hold = true;
  let saving!: Promise<void>;
  if (handoff === 'before-save') await show('prepared');
  await act(async () => { saving = apply('prepared'); });
  if (handoff === 'during-save') await show('prepared');
  await act(async () => { native.release!({ enabled: true }); await saving; });
  expect(latest.enabled).toBe(true);
  await act(async () => accept('prepared'));
  expect(native.writes).toEqual([true]);
  await show(null);
  expect(latest.enabled).toBe(false);
});

test('returning to the target after unrelated navigation cannot revive an old draft callback', async () => {
  await show(null);
  await act(async () => latest.onChange(true));
  const apply = latest.applyToSession;
  await show('another-chat'); await show('prepared');
  await expect(apply('prepared')).rejects.toThrow();
  expect(native.writes).toEqual([]);
});

test('a retry accepted by the exact newly bound chat can retire its original failed-send draft', async () => {
  await show(null);
  await act(async () => latest.onChange(true));
  await act(async () => latest.applyToSession('prepared'));
  await show('prepared');
  await act(async () => latest.onSessionAccepted('prepared'));
  await show(null);
  expect(latest.enabled).toBe(false);
});

test('a delayed draft save response cannot replace a newer live choice in its exact successor', async () => {
  await show(null);
  await act(async () => latest.onChange(true));
  const apply = latest.applyToSession; const accept = latest.onSessionAccepted;
  native.hold = true;
  let saving!: Promise<void>;
  await act(async () => { saving = apply('prepared'); });
  const release = native.release!;
  native.hold = false;
  await show('prepared');
  await act(async () => latest.onChange(false));
  await act(async () => { release({ enabled: true }); await saving; accept('prepared'); });
  expect(native.enabled).toBe(false);
  expect(latest.enabled).toBe(false);
});
