import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { onToastDispatchedForTest } from '../../../../../components/toast.js';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { useHarnessThreadView } from '../useHarnessThreadView.js';

const native = vi.hoisted(() => ({ page: vi.fn() }));
vi.mock('../../../../../platform/tauri/harness/snapshots.js', () => ({ getHarnessConversationPageBefore: native.page }));
vi.mock('../useTranscriptActions.js', () => ({ useTranscriptActions: () => ({ answeredRequests: new Set() }) }));
vi.mock('../useCompletionSummary.js', () => ({ useCompletionSummary: () => ({ completionSummary: null, latestCompletedTurn: null }) }));
vi.mock('../useTaskMarkers.js', () => ({ useTaskMarkers: () => ({ leadingMarkers: [], markersAfterEntry: new Map() }) }));
vi.mock('../useTranscriptLiveTail.js', async () => {
  const { useRef } = await import('react');
  return { useTranscriptLiveTail: () => ({
    scrollRef: useRef<HTMLDivElement>(null), isAtLatest: false, scrollToBottom: vi.fn(), markAtLatest: vi.fn(),
  }) };
});
vi.mock('../useConversationSync.js', async () => {
  const { useState } = await import('react');
  return { useConversationSync: () => {
    const [items, setItems] = useState([item(3), item(4)]);
    const [turns, setTurns] = useState([]);
    return { items, setItems, turns, setTurns, pendingItems: [], deltaTails: [],
      setPendingItems: vi.fn(), setDeltaTails: vi.fn(), setSubagentTasks: vi.fn(), setError: vi.fn() };
  } };
});

function item(sequence: number): HarnessLedgerItem {
  return { id: `item-${sequence}`, sequence, source: 'user', kind: 'user_message', turnId: null,
    parentItemId: null, textContent: `Request ${sequence}`, payloadJson: null, contentSha256: null,
    createdAt: 1, contentBlocks: [], contentBlocksTruncated: false };
}
const older = { items: [item(1), item(2)], turns: [], tasks: [] };
let host: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof useHarnessThreadView>;
let frames: FrameRequestCallback[];
let scrollTop: number;
let rowHeight: number;
function Probe({ id }: { id: string }) {
  current = useHarnessThreadView({ conversationId: id });
  return <div ref={current.liveTail.scrollRef}>{current.items.map((entry) => <p key={entry.id}>{entry.textContent}</p>)}</div>;
}
const render = async (id = 'chat') => act(async () => root.render(<Probe id={id} />));

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  frames = [];
  scrollTop = 0;
  rowHeight = 100;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { frames.push(callback); return frames.length; });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  native.page.mockResolvedValue(older);
  await render();
  Object.defineProperties(host.firstElementChild!, {
    scrollHeight: { get: () => host.querySelectorAll('p').length * rowHeight },
    scrollTop: { get: () => scrollTop, set: (value: number) => { scrollTop = value; } },
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

test('restores the reader anchor after DOM commit even when animation callbacks run first', async () => {
  await act(async () => {
    await current.loadOlder();
    // An animation frame can run while React still has the old DOM committed.
    expect(host.querySelectorAll('p')).toHaveLength(2);
    frames.splice(0).forEach((callback) => callback(0));
  });
  expect(host.querySelectorAll('p')).toHaveLength(4);
  expect(scrollTop).toBe(200);
});

test('a late older-page response cannot mutate or reposition a different conversation', async () => {
  let complete!: (page: typeof older) => void;
  native.page.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  let pending!: Promise<void>;
  await act(async () => { pending = current.loadOlder(); });
  await render('next-chat');
  await act(async () => { complete(older); await pending; });
  expect(current.items.map((entry) => entry.sequence)).toEqual([3, 4]);
  expect(scrollTop).toBe(0);
});

test('an empty page cannot arm an anchor for an unrelated subsequent item', async () => {
  native.page.mockResolvedValueOnce({ items: [], turns: [], tasks: [] });
  await act(async () => current.loadOlder());
  await act(async () => current.setItems((items) => [...items, item(5)]));
  expect(scrollTop).toBe(0);
});

test('layout changes during the request are excluded from prepended row height', async () => {
  let complete!: (page: typeof older) => void;
  native.page.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  let pending!: Promise<void>;
  await act(async () => { pending = current.loadOlder(); });
  rowHeight = 150;
  await act(async () => { complete(older); await pending; });
  expect(scrollTop).toBe(300);
});

test('a failed older-page load shows a toast without wiping out loaded items via setError', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.uniqueID));
  native.page.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { await current.loadOlder(); });
  off();
  expect(current.setError).not.toHaveBeenCalled();
  expect(current.items.map((entry) => entry.sequence)).toEqual([3, 4]);
  expect(toasts).toEqual(['transcript:older']);
});
