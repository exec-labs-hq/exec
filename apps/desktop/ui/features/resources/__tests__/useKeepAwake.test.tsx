import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({
  supported: true,
  held: false,
  calls: [] as boolean[],
  fail: false,
}));

vi.mock('../../../platform/tauri/app.js', () => ({
  keepAwakeSupported: () => Promise.resolve(native.supported),
  setKeepAwake: (active: boolean) => {
    native.calls.push(active);
    if (native.fail) return Promise.reject(new Error('native down'));
    native.held = active;
    return Promise.resolve(active);
  },
  getProcessResources: () => Promise.resolve(null),
}));

import { onToastDispatchedForTest } from '../../../components/toast.js';
import { KEEP_AWAKE_STORAGE_KEY, keepAwakeLabel } from '../model/keep-awake.js';
import { useKeepAwake } from '../runtime/useKeepAwake.js';

/** Exposes the hook's state as attributes, and a control that picks On the way the menu does. */
function Probe({ workingAgents }: { workingAgents: number }): React.JSX.Element {
  const { supported, mode, active, setMode } = useKeepAwake(workingAgents);
  return <button type="button" data-supported={supported} data-state={`${keepAwakeLabel(mode)}, ${active ? 'active' : 'inactive'}`} onClick={() => setMode('on')} />;
}

let root: Root;
let host: HTMLDivElement;
const show = (workingAgents: number) => act(async () => root.render(<Probe workingAgents={workingAgents} />));
const probe = () => host.querySelector('button');
const state = () => probe()?.getAttribute('data-state');
const lastCall = () => native.calls[native.calls.length - 1];

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  native.supported = true; native.held = false; native.calls = []; native.fail = false;
  window.localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

test('reports unsupported where the host cannot keep itself awake', async () => {
  native.supported = false;
  await show(3);
  expect(probe()?.getAttribute('data-supported')).toBe('false');
  expect(native.calls).toEqual([]);
});

test('Off never holds, even while agents work', async () => {
  window.localStorage.setItem(KEEP_AWAKE_STORAGE_KEY, 'off');
  await show(5);
  expect(native.held).toBe(false);
  expect(state()).toBe('Off, inactive');
});

test('Agent mode holds only while an agent works and releases when the last one stops', async () => {
  window.localStorage.setItem(KEEP_AWAKE_STORAGE_KEY, 'auto');
  await show(0);
  expect(native.held).toBe(false);
  await show(2);
  expect(native.held).toBe(true);
  expect(state()).toBe('Agent, active');
  await show(1);
  expect(native.held).toBe(true);
  await show(0);
  expect(native.held).toBe(false);
  expect(lastCall()).toBe(false);
});

test('On mode holds continuously with no agents at all', async () => {
  window.localStorage.setItem(KEEP_AWAKE_STORAGE_KEY, 'on');
  await show(0);
  expect(native.held).toBe(true);
  expect(state()).toBe('On, active');
});

test('picking a mode applies it at once and remembers it', async () => {
  await show(0);
  await act(async () => (probe() as HTMLButtonElement).click());
  expect(native.held).toBe(true);
  expect(window.localStorage.getItem(KEY())).toBe('on');
});

test('while wanted it re-asserts on a timer so an ended hold comes back', async () => {
  window.localStorage.setItem(KEEP_AWAKE_STORAGE_KEY, 'on');
  await show(0);
  const before = native.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(native.calls.length).toBeGreaterThan(before);
});

test('it never re-asserts while not wanted', async () => {
  await show(0);
  const before = native.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
  expect(native.calls.length).toBe(before);
});

test('a native failure shows inactive instead of claiming a hold and dispatches error toast', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  window.localStorage.setItem(KEEP_AWAKE_STORAGE_KEY, 'on');
  native.fail = true;
  await show(0);
  off();
  expect(state()).toBe('On, inactive');
  expect(toasts).toContain("Couldn't keep Mac awake. Try again.");
});

test('with nothing chosen it starts on Agent: holds while agents work, not otherwise', async () => {
  await show(0);
  expect(native.held).toBe(false);
  expect(state()).toBe('Agent, inactive');
  await show(4);
  expect(native.held).toBe(true);
});

test('a corrupted stored value also starts on Agent', async () => {
  window.localStorage.setItem(KEEP_AWAKE_STORAGE_KEY, 'banana');
  await show(4);
  expect(native.held).toBe(true);
});

test('releases the native keep-awake hold on unmount such as sign-out', async () => {
  window.localStorage.setItem(KEEP_AWAKE_STORAGE_KEY, 'on');
  await show(0);
  expect(native.held).toBe(true);

  await act(async () => root.unmount());
  expect(native.held).toBe(false);
  expect(lastCall()).toBe(false);
  root = createRoot(host);
});

function KEY(): string { return KEEP_AWAKE_STORAGE_KEY; }
