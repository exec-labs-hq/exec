import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { usePolledQuery, type PolledQuery } from '../use-polled-query.js';

const POLL_MS = 5000;

let host: HTMLDivElement;
let root: Root;
let queryKey: string | null;
let state: PolledQuery<string[]>;
let visibility: DocumentVisibilityState;
const fetchMock = vi.fn<() => Promise<string[]>>();
const seenStatuses: string[] = [];

function Probe(): React.JSX.Element {
  state = usePolledQuery(queryKey, fetchMock, POLL_MS);
  seenStatuses.push(state.status);
  return <output>{state.status}</output>;
}

async function render(): Promise<void> {
  await act(async () => {
    root.render(<Probe />);
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  seenStatuses.length = 0;
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  queryKey = 'repo_1';
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

test('retains error status across poll ticks and manual retries until a retry succeeds', async () => {
  let rejectSecond: (reason?: unknown) => void = () => undefined;
  let resolveThird: (value: string[]) => void = () => undefined;
  fetchMock
    .mockRejectedValueOnce(new Error('Boom'))
    .mockReturnValueOnce(new Promise<string[]>((_resolve, reject) => { rejectSecond = reject; }))
    .mockReturnValueOnce(new Promise<string[]>((resolve) => { resolveThird = resolve; }))
    .mockReturnValueOnce(new Promise<string[]>(() => undefined));

  await render();
  expect(state.status).toBe('error');
  expect(state.data).toBeNull();
  seenStatuses.length = 0;

  await advance(POLL_MS);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(state.status).toBe('error');
  expect(seenStatuses).not.toContain('loading');

  await act(async () => { rejectSecond(new Error('Boom')); });
  expect(state.status).toBe('error');
  seenStatuses.length = 0;

  await act(async () => { void state.refresh(); });
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(state.status).toBe('error');
  expect(seenStatuses).not.toContain('loading');

  await act(async () => { resolveThird(['r1']); });
  expect(state.status).toBe('ready');
  expect(state.data).toEqual(['r1']);

  queryKey = 'repo_2';
  await render();
  expect(state.status).toBe('loading');
  expect(state.data).toBeNull();
});

test('invalidates in-flight requests and queued reruns when key becomes null or the component unmounts', async () => {
  let resolveNullCase: (value: string[]) => void = () => undefined;
  fetchMock
    .mockReturnValueOnce(new Promise<string[]>((resolve) => { resolveNullCase = resolve; }))
    .mockResolvedValue(['unexpected']);

  await render();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(async () => { void state.refresh(); });

  queryKey = null;
  await render();
  expect(state.status).toBe('idle');
  expect(state.data).toBeNull();

  await act(async () => { resolveNullCase(['stale']); });
  expect(state.status).toBe('idle');
  expect(state.data).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);

  await advance(POLL_MS * 2);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(fetchMock).toHaveBeenCalledTimes(1);

  fetchMock.mockReset();
  let resolveUnmountCase: (value: string[]) => void = () => undefined;
  fetchMock
    .mockReturnValueOnce(new Promise<string[]>((resolve) => { resolveUnmountCase = resolve; }))
    .mockResolvedValue(['after-unmount']);

  queryKey = 'repo_3';
  await render();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(async () => { void state.refresh(); });

  await act(async () => root.unmount());
  await act(async () => { resolveUnmountCase(['stale-unmount']); });
  await advance(POLL_MS * 2);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });

  expect(fetchMock).toHaveBeenCalledTimes(1);
  root = createRoot(host);
});
