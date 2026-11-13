import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LoopView } from '../model/contracts.js';
import { useOwnedLoopsIndex } from '../runtime/useOwnedLoopsIndex.js';

const mocks = vi.hoisted(() => ({list: vi.fn(), listeners: new Map<string, Set<(payload?: unknown) => void>>()}));
vi.mock('../api.js', () => ({loopList: mocks.list}));
vi.mock('../../../platform/tauri/events.js', () => ({on: (name: string, callback: (payload?: unknown) => void) => {
  const callbacks = mocks.listeners.get(name) ?? new Set(); mocks.listeners.set(name, callbacks); callbacks.add(callback);
  return Promise.resolve(() => callbacks.delete(callback));
}}));
let host: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof useOwnedLoopsIndex>;
const rendered: string[][] = [];
const loop = (id: string): LoopView => ({id,projectId:'project',projectName:'Project',name:id,goal:'Keep checks passing',state:'enabled',schedule:null,timeLimitSeconds:3600,nextDueAtMs:null,version:1});
function Probe({owner}: {owner: string | null}) {
  current = useOwnedLoopsIndex(owner);
  rendered.push(current.loops.map((item) => item.id));
  return <span>{current.loops.map((item) => item.id).join(',')}</span>;
}
function pending() {
  let resolve!: (value: LoopView[]) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<LoopView[]>((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
}
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  mocks.list.mockReset(); mocks.listeners.clear(); rendered.length = 0;
});
afterEach(async () => {await act(async () => root.unmount()); host.remove();});
async function render(owner: string | null) {await act(async () => root.render(<Probe owner={owner} />));}

test('switching A to B blanks A on the first render while B read is unanswered', async () => {
  const b = pending(); mocks.list.mockResolvedValueOnce([loop('loop-a')]).mockReturnValueOnce(b.promise);
  await render('owner-a'); expect(host.textContent).toBe('loop-a');
  const before = rendered.length; await render('owner-b');
  expect(rendered[before]).toEqual([]);
  expect(current.loops).toEqual([]); expect(current.status).toBe('loading');
  await act(async () => b.resolve([loop('loop-b')])); expect(host.textContent).toBe('loop-b');
});

test('a late A read cannot overwrite the newer B snapshot', async () => {
  const a = pending(); mocks.list.mockReturnValueOnce(a.promise).mockResolvedValueOnce([loop('loop-b')]);
  await render('owner-a'); await render('owner-b');
  await act(async () => a.resolve([loop('loop-a')]));
  expect(host.textContent).toBe('loop-b'); expect(current.status).toBe('ready');
});

test('a late A error cannot replace B with an error or old data', async () => {
  const a = pending(); mocks.list.mockReturnValueOnce(a.promise).mockResolvedValueOnce([loop('loop-b')]);
  await render('owner-a'); await render('owner-b');
  await act(async () => a.reject(new Error('A read failed')));
  expect(host.textContent).toBe('loop-b'); expect(current.status).toBe('ready');
});

test('sign-out blanks immediately and refresh plus change events cannot read personal Loops', async () => {
  mocks.list.mockResolvedValue([loop('loop-a')]); await render('owner-a');
  const oldHint = [...mocks.listeners.get('exec://loops-changed')!][0]!;
  const before = rendered.length; await render(null);
  expect(rendered[before]).toEqual([]); expect(current.loops).toEqual([]);
  await act(async () => {oldHint(); await current.refresh();});
  expect(mocks.list).toHaveBeenCalledOnce();
});

test('returning A after B cannot admit a receipt from the earlier A epoch', async () => {
  const oldA = pending();
  mocks.list.mockReturnValueOnce(oldA.promise).mockResolvedValueOnce([loop('loop-b')]).mockResolvedValueOnce([loop('new-a')]);
  await render('owner-a'); await render('owner-b'); await render('owner-a');
  await act(async () => oldA.resolve([loop('old-a')]));
  expect(host.textContent).toBe('new-a');
});

test('returning A starts blank even when an earlier A snapshot was already loaded', async () => {
  const b = pending(); const a = pending();
  mocks.list.mockResolvedValueOnce([loop('old-a')]).mockReturnValueOnce(b.promise).mockReturnValueOnce(a.promise);
  await render('owner-a'); await render('owner-b');
  const before = rendered.length; await render('owner-a');
  expect(rendered[before]).toEqual([]);
  expect(current.status).toBe('loading');
  await act(async () => {b.resolve([loop('loop-b')]); a.resolve([loop('new-a')]);});
  expect(host.textContent).toBe('new-a');
});

test('an old account listener cannot refresh using the newly selected account', async () => {
  mocks.list.mockResolvedValueOnce([loop('loop-a')]).mockResolvedValueOnce([loop('loop-b')]);
  await render('owner-a'); const oldHint = [...mocks.listeners.get('exec://loop-run-changed')!][0]!;
  await render('owner-b'); expect(host.textContent).toBe('loop-b');
  await act(async () => oldHint());
  expect(mocks.list).toHaveBeenCalledTimes(2);
  expect(host.textContent).toBe('loop-b');
});

test('current owner events refresh and newest refresh wins without account mixing', async () => {
  const stale = pending(); const fresh = pending(); mocks.list.mockResolvedValueOnce([loop('first')]).mockReturnValueOnce(stale.promise).mockReturnValueOnce(fresh.promise);
  await render('owner-a');
  await act(async () => {for (const callback of mocks.listeners.get('exec://loops-changed')!) callback();});
  await act(async () => {void current.refresh();});
  await act(async () => fresh.resolve([loop('fresh')]));
  await act(async () => stale.resolve([loop('stale')]));
  expect(host.textContent).toBe('fresh');
});

test('core service healthy event recovers personal Loops snapshot after an initial load failure', async () => {
  mocks.list.mockRejectedValueOnce(new Error('signed_out')).mockResolvedValueOnce([loop('recovered')]);
  await render('owner-a');
  expect(current.status).toBe('error');
  expect(host.textContent).toBe('');
  const healthListeners = mocks.listeners.get('service:health');
  expect(healthListeners?.size).toBeGreaterThan(0);
  await act(async () => {
    for (const callback of healthListeners!) {
      callback({ service: 'core', state: 'healthy', message: 'Exec is ready.', retryable: false });
    }
  });
  expect(current.status).toBe('ready');
  expect(host.textContent).toBe('recovered');
});
