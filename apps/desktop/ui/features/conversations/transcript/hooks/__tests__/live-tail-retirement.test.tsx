import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessConversationSnapshot } from '../../../../../entities/harness/model/conversation.js';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { clearLiveTailBuffers, readLiveTailBuffer } from '../../model/live-tail-buffer.js';
import { useConversationSync } from '../useConversationSync.js';

const mocks = vi.hoisted(() => ({
  getHarnessConversationPageBefore: vi.fn(),
  getHarnessConversationSnapshot: vi.fn(),
  onHarnessEvent: vi.fn(),
  onHarnessPersistenceFailure: vi.fn(),
  onHarnessResynchronise: vi.fn(),
  on: vi.fn(),
}));

vi.mock('../../../../../platform/tauri/events.js', () => ({ on: mocks.on }));

vi.mock('../../../../../platform/tauri/harness/events.js', () => ({
  onHarnessEvent: mocks.onHarnessEvent,
  onHarnessPersistenceFailure: mocks.onHarnessPersistenceFailure,
  onHarnessResynchronise: mocks.onHarnessResynchronise,
}));

vi.mock('../../../../../platform/tauri/harness/snapshots.js', () => ({
  getHarnessConversationPageBefore: mocks.getHarnessConversationPageBefore,
  getHarnessConversationSnapshot: mocks.getHarnessConversationSnapshot,
}));

let host: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof useConversationSync> | null = null;

const item = (id: string, sequence: number): HarnessLedgerItem => ({
  id,
  sequence,
  source: 'harness',
  kind: 'assistant_message',
  turnId: 'turn_1',
  parentItemId: null,
  textContent: 'Saved response',
  payloadJson: null,
  contentSha256: null,
  createdAt: 1,
  contentBlocks: [],
  contentBlocksTruncated: false,
});

function snapshot(
  conversationId: string,
  overrides: Partial<HarnessConversationSnapshot['binding']> = {},
  items: HarnessLedgerItem[] = [],
): HarnessConversationSnapshot {
  return {
    binding: {
      id: conversationId,
      threadId: 'thread_1',
      title: 'Conversation',
      harnessId: 'codex',
      nativeSessionId: 'native_1',
      selectedModelId: 'model_1',
      adapterVersion: '1',
      state: 'working',
      lastSequence: items.at(-1)?.sequence ?? 0,
      createdAt: 1,
      updatedAt: 1,
      ...overrides,
    },
    items,
    turns: [],
    tasks: [],
  };
}

function Probe({
  conversationId,
  initialSnapshot,
}: {
  conversationId: string;
  initialSnapshot?: HarnessConversationSnapshot;
}): React.JSX.Element {
  const atLatestRef = useRef(true);
  current = useConversationSync({ conversationId, atLatestRef, initialSnapshot });
  return <span>{current.state}</span>;
}

async function render(
  conversationId: string,
  initialSnapshot?: HarnessConversationSnapshot,
): Promise<void> {
  await act(async () => {
    root.render(<Probe conversationId={conversationId} initialSnapshot={initialSnapshot} />);
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  clearLiveTailBuffers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.getHarnessConversationPageBefore.mockImplementation(() => new Promise(() => {}));
  mocks.getHarnessConversationSnapshot.mockImplementation(() => new Promise(() => {}));
  mocks.onHarnessEvent.mockResolvedValue(vi.fn());
  mocks.onHarnessResynchronise.mockResolvedValue(vi.fn());
  mocks.onHarnessPersistenceFailure.mockResolvedValue(vi.fn());
  mocks.on.mockResolvedValue(vi.fn());
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  clearLiveTailBuffers();
  vi.useRealTimers();
  vi.clearAllMocks();
});

test('terminal turn event retires committed deltaTails and cancels pending rAF fragments for that turn', async () => {
  await render('conversation_1');
  const onEvent = mocks.onHarnessEvent.mock.calls[0]?.[0] as (event: never) => void;
  expect(onEvent).toBeDefined();

  // First fragment commits on the animation frame.
  await act(async () => {
    onEvent({
      eventId: 'ev_1',
      sessionId: 'conversation_1',
      execTurnId: 'turn_1',
      sequence: 1,
      at: 1,
      event: { kind: 'message_delta', itemId: 'msg_1', text: 'hello ' },
    } as never);
    await vi.advanceTimersByTimeAsync(16);
  });
  expect(current?.deltaTails).toHaveLength(1);

  // Second fragment is queued in pendingDeltasRef (not yet flushed), then turn completes before next frame.
  await act(async () => {
    onEvent({
      eventId: 'ev_2',
      sessionId: 'conversation_1',
      execTurnId: 'turn_1',
      sequence: 2,
      at: 2,
      event: { kind: 'message_delta', itemId: 'msg_1', text: 'world' },
    } as never);
    onEvent({
      eventId: 'ev_3',
      sessionId: 'conversation_1',
      execTurnId: 'turn_1',
      sequence: 3,
      at: 3,
      event: { kind: 'turn', status: 'completed' },
    } as never);
    await vi.advanceTimersByTimeAsync(16);
  });

  expect(current?.deltaTails).toEqual([]);
  expect(readLiveTailBuffer('conversation_1')).toEqual([]);
});

test('incremental refresh clears deltaTails and live-tail buffer when binding settles, and updates harnessId', async () => {
  const initialItems = [item('item_1', 7)];
  const workingSnap = snapshot('conversation_1', { state: 'working', harnessId: 'codex' }, initialItems);
  mocks.getHarnessConversationSnapshot.mockResolvedValue(workingSnap);
  mocks.getHarnessConversationPageBefore.mockResolvedValue(workingSnap);

  await render('conversation_1', workingSnap);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(current?.harnessId).toBe('codex');

  const onEvent = mocks.onHarnessEvent.mock.calls[0]?.[0] as (event: never) => void;
  const onResync = mocks.onHarnessResynchronise.mock.calls[0]?.[0] as (sessionId: string) => void;
  expect(onEvent).toBeDefined();
  expect(onResync).toBeDefined();

  // Stream a live delta while working.
  await act(async () => {
    onEvent({
      eventId: 'ev_live',
      sessionId: 'conversation_1',
      execTurnId: 'turn_2',
      sequence: 8,
      at: 8,
      event: { kind: 'message_delta', itemId: 'msg_live', text: 'streaming...' },
    } as never);
    await vi.advanceTimersByTimeAsync(16);
  });
  expect(current?.deltaTails).toHaveLength(1);
  expect(readLiveTailBuffer('conversation_1')).toHaveLength(1);

  // Incremental refresh observes conversation settled (state: 'idle') and switched harnessId to 'claude_code'.
  const settledSnap = snapshot(
    'conversation_1',
    { state: 'idle', harnessId: 'claude_code' },
    initialItems,
  );
  mocks.getHarnessConversationSnapshot.mockResolvedValue(settledSnap);
  mocks.getHarnessConversationPageBefore.mockResolvedValue(settledSnap);

  await act(async () => {
    onResync('conversation_1');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(current?.state).toBe('idle');
  expect(current?.harnessId).toBe('claude_code');
  expect(current?.deltaTails).toEqual([]);
  expect(readLiveTailBuffer('conversation_1')).toEqual([]);
});

test('stale idle incremental refresh does not wipe Turn 2 deltas when another refresh is already queued', async () => {
  const initialItems = [item('item_1', 7)];
  const workingSnap = snapshot('conversation_1', { state: 'working' }, initialItems);
  mocks.getHarnessConversationSnapshot.mockResolvedValue(workingSnap);
  mocks.getHarnessConversationPageBefore.mockResolvedValue(workingSnap);

  await render('conversation_1', workingSnap);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });

  const onEvent = mocks.onHarnessEvent.mock.calls[0]?.[0] as (event: never) => void;
  const onResync = mocks.onHarnessResynchronise.mock.calls[0]?.[0] as (sessionId: string) => void;

  // Hold Turn 1's incremental snapshot in flight.
  let resolveTurn1Snap!: (snap: HarnessConversationSnapshot) => void;
  mocks.getHarnessConversationSnapshot.mockImplementationOnce(
    () => new Promise<HarnessConversationSnapshot>((resolve) => { resolveTurn1Snap = resolve; }),
  );
  // Follow-up refresh (queued by Turn 2 start) returns working state.
  mocks.getHarnessConversationSnapshot.mockResolvedValue(workingSnap);

  await act(async () => {
    onResync('conversation_1');
    await Promise.resolve();
  });

  // While Turn 1 refresh is still in flight, Turn 2 starts (queuing a refresh) and streams a delta.
  await act(async () => {
    onEvent({
      eventId: 'ev_t2_start',
      sessionId: 'conversation_1',
      execTurnId: 'turn_2',
      sequence: 8,
      at: 8,
      event: { kind: 'turn', status: 'started' },
    } as never);
    onEvent({
      eventId: 'ev_t2_delta',
      sessionId: 'conversation_1',
      execTurnId: 'turn_2',
      sequence: 9,
      at: 9,
      event: { kind: 'message_delta', itemId: 'msg_t2', text: 'turn 2 early delta' },
    } as never);
    await vi.advanceTimersByTimeAsync(16);
  });
  expect(current?.deltaTails).toHaveLength(1);

  // Now Turn 1's stale 'idle' response resolves; because refreshQueued is true, Turn 2's delta survives.
  const staleIdle = snapshot('conversation_1', { state: 'idle' }, initialItems);
  mocks.getHarnessConversationPageBefore.mockResolvedValueOnce(staleIdle);
  await act(async () => {
    resolveTurn1Snap(staleIdle);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(current?.deltaTails).toEqual([expect.objectContaining({
    execTurnId: 'turn_2',
    itemId: 'msg_t2',
    text: 'turn 2 early delta',
  })]);
  expect(readLiveTailBuffer('conversation_1')).toHaveLength(1);
});
