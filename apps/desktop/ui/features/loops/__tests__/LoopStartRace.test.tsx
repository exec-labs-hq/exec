import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { LoopResumeReceipt } from '../model/run-page.js';
import { useLoopRunStart } from '../runtime/useLoopRunStart.js';

const mocks = vi.hoisted(() => ({start: vi.fn()}));
vi.mock('../api/run-page.js', () => ({loopRunStart: mocks.start}));
vi.mock('../runtime/useLoopRun.js', () => ({useLoopRun: () => ({snapshot: null, error: null})}));
let host: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof useLoopRunStart>;
function Probe({loopId}: {loopId: string}) {
  current = useLoopRunStart(loopId);
  return null;
}
function pending() {
  let resolve!: (receipt: LoopResumeReceipt) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<LoopResumeReceipt>((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
}
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {await act(async () => root.unmount()); host.remove(); vi.clearAllMocks();});
async function render(loopId: string) {await act(async () => root.render(<Probe loopId={loopId} />));}

test('a start receipt from Loop A cannot become Loop B pending state after navigation', async () => {
  const a = pending(); mocks.start.mockReturnValueOnce(a.promise);
  await render('loop-a');
  await act(async () => {void current.start();});
  await render('loop-b');
  expect(current.busy).toBe(false);
  await act(async () => a.resolve({runId: 'run-a', admitted: true, reasonCode: null}));
  expect(current.runId).toBeNull();
  expect(current.status).toBeNull();
  expect(current.error).toBeNull();
});

test('a late Loop A failure cannot show a start error on Loop B', async () => {
  const a = pending(); mocks.start.mockReturnValueOnce(a.promise);
  await render('loop-a');
  await act(async () => {void current.start();});
  await render('loop-b');
  await act(async () => a.reject(new Error('the old request did not answer')));
  expect(current.error).toBeNull();
  expect(current.runId).toBeNull();
});

test('Loop B can start while a Loop A admission request is still unanswered', async () => {
  const a = pending(); const b = pending();
  mocks.start.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  await render('loop-a'); await act(async () => {void current.start();});
  await render('loop-b'); await act(async () => {void current.start();});
  expect(mocks.start.mock.calls.map(([loop]) => loop)).toEqual(['loop-a', 'loop-b']);
  await act(async () => {
    a.resolve({runId: 'run-a', admitted: true, reasonCode: null});
    b.resolve({runId: 'run-b', admitted: true, reasonCode: null});
  });
  expect(current.runId).toBe('run-b');
});
