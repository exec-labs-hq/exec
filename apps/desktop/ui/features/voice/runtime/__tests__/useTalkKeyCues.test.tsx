import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { StateChangedPayload } from '../../../../platform/tauri/event-contract.js';
import { UNHEARD_HINT_MS, useTalkKeyCues } from '../useTalkKeyCues.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const bus = vi.hoisted(() => ({ handlers: new Map<string, (payload: unknown) => void>(), initial: null as unknown }));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, fn: (payload: unknown) => void) => {
    bus.handlers.set(name, fn);
    return () => { bus.handlers.delete(name); };
  }),
}));
vi.mock('../../../../platform/tauri/state.js', () => ({
  getState: async () => ({ state: bus.initial, error: null, muted: false }),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let seen = { handsFree: false, unheard: false };
function Probe(): null {
  seen = useTalkKeyCues();
  return null;
}
const emit = async (name: string, payload: unknown = {}): Promise<void> => {
  await act(async () => { bus.handlers.get(name)?.(payload); });
};
const changed = (state: StateChangedPayload['state'], mode: StateChangedPayload['mode'] = null): StateChangedPayload => ({ state, mode, session_id: 's' });

beforeEach(() => { vi.useFakeTimers(); host = document.createElement('div'); root = createRoot(host); bus.initial = null; });
afterEach(async () => { await act(async () => { root.unmount(); }); vi.useRealTimers(); });
const mount = async (): Promise<void> => { await act(async () => { root.render(<Probe />); }); };

test('hands-free follows the mode, including while the voice speaks', async () => {
  await mount();
  await emit('state:changed', changed('handsfree_locked', 'hands_free'));
  expect(seen.handsFree).toBe(true);
  await emit('state:changed', changed('speaking', 'hands_free'));
  expect(seen.handsFree).toBe(true);
  await emit('state:changed', changed('on_call'));
  expect(seen.handsFree).toBe(false);
});

test('a window opened mid-call reads the lock it missed', async () => {
  bus.initial = changed('speaking', 'hands_free');
  await mount();
  expect(seen.handsFree).toBe(true);
});

test('the not-heard hint lasts a few seconds, and a second one restarts it', async () => {
  await mount();
  await emit('voice:unheard');
  expect(seen.unheard).toBe(true);
  await act(async () => { vi.advanceTimersByTime(UNHEARD_HINT_MS - 500); });
  await emit('voice:unheard');
  await act(async () => { vi.advanceTimersByTime(UNHEARD_HINT_MS - 500); });
  expect(seen.unheard).toBe(true);
  await act(async () => { vi.advanceTimersByTime(1_000); });
  expect(seen.unheard).toBe(false);
});

test('pressing the keys again or ending the call clears the hint at once', async () => {
  await mount();
  for (const state of ['ptt_arming', 'ptt_capture', 'idle'] as const) {
    await emit('voice:unheard');
    await emit('state:changed', changed(state));
    expect(seen.unheard).toBe(false);
  }
});
