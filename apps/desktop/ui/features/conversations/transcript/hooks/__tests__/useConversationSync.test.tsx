import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessConversationSnapshot } from '../../../../../entities/harness/model/conversation.js';
import type {
  HarnessLedgerItem,
  HarnessSubagentTask,
} from '../../../../../entities/harness/model/ledger.js';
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
let stopEvent: ReturnType<typeof vi.fn>;
let stopResynchronise: ReturnType<typeof vi.fn>;
let stopPersistenceFailure: ReturnType<typeof vi.fn>;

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
  items: HarnessLedgerItem[] = [],
  tasks: HarnessSubagentTask[] = [],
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
    },
    items,
    turns: [],
    tasks,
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
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  stopEvent = vi.fn();
  stopResynchronise = vi.fn();
  stopPersistenceFailure = vi.fn();
  mocks.getHarnessConversationPageBefore.mockImplementation(() => new Promise(() => {}));
  mocks.getHarnessConversationSnapshot.mockImplementation(() => new Promise(() => {}));
  mocks.onHarnessEvent.mockResolvedValue(stopEvent);
  mocks.onHarnessResynchronise.mockResolvedValue(stopResynchronise);
  mocks.onHarnessPersistenceFailure.mockResolvedValue(stopPersistenceFailure);
  mocks.on.mockResolvedValue(vi.fn());
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

test('seeds only a matching conversation snapshot', async () => {
  await render('conversation_2', snapshot('conversation_1', [item('item_1', 7)]));

  expect(current?.items).toEqual([]);
  expect(current?.turns).toEqual([]);
  expect(current?.state).toBe('idle');
  expect(current?.initialLoading).toBe(true);

  await render('conversation_1', snapshot('conversation_1', [item('item_1', 7)]));
  expect(current?.items.map((entry) => entry.id)).toEqual(['item_1']);
  expect(current?.state).toBe('working');
  expect(current?.initialLoading).toBe(false);
});

test('keeps the child task projection separate from timeline items', async () => {
  const tasks: HarnessSubagentTask[] = [{
    id: 'child-planner',
    spawnTurnId: 'turn_1',
    label: 'Planner',
    role: 'Planner',
    status: 'working',
    startedAt: 1,
    updatedAt: 1,
    completedAt: null,
  }];

  await render('conversation_1', snapshot('conversation_1', [item('item_1', 7)], tasks));

  expect(current?.items.map((entry) => entry.id)).toEqual(['item_1']);
  expect(current?.subagentTasks).toEqual(tasks);
});

test('batches ordered deltas and fences old subscriptions when the conversation changes', async () => {
  await render('conversation_1');
  const firstEventHandler = mocks.onHarnessEvent.mock.calls[0]?.[0] as ((event: never) => void) | undefined;
  expect(firstEventHandler).toBeDefined();

  await act(async () => {
    firstEventHandler?.({
      eventId: 'event_1',
      sessionId: 'conversation_1',
      execTurnId: 'turn_1',
      sequence: 1,
      at: 1,
      event: { kind: 'message_delta', itemId: 'message_1', text: 'first ' },
    } as never);
    firstEventHandler?.({
      eventId: 'event_2',
      sessionId: 'conversation_1',
      execTurnId: 'turn_1',
      sequence: 2,
      at: 2,
      event: { kind: 'message_delta', itemId: 'message_1', text: 'second' },
    } as never);
    await vi.advanceTimersByTimeAsync(16);
  });
  expect(current?.deltaTails).toEqual([expect.objectContaining({
    conversationId: 'conversation_1',
    execTurnId: 'turn_1',
    itemId: 'message_1',
    text: 'first second',
  })]);

  await render('conversation_2');
  expect(stopEvent).toHaveBeenCalledTimes(1);
  expect(stopResynchronise).toHaveBeenCalledTimes(1);
  expect(stopPersistenceFailure).toHaveBeenCalledTimes(1);

  await act(async () => {
    firstEventHandler?.({
      eventId: 'event_3',
      sessionId: 'conversation_1',
      execTurnId: 'turn_1',
      sequence: 3,
      at: 3,
      event: { kind: 'message_delta', itemId: 'message_1', text: 'stale' },
    } as never);
    await vi.advanceTimersByTimeAsync(16);
  });
  expect(current?.deltaTails).toEqual([]);
});

test('turn-local persistence failure preserves conversation state and records turn fault', async () => {
  await render('conversation_1');
  const failureHandler = mocks.onHarnessPersistenceFailure.mock.calls[0]?.[0] as (
    failure: { conversationId: string; execTurnId: string | null; category: string; scope: string }
  ) => void;
  expect(failureHandler).toBeDefined();

  await act(async () => {
    failureHandler({
      conversationId: 'conversation_1',
      execTurnId: 'turn_42',
      category: 'event_persistence',
      scope: 'turn',
    });
  });

  expect(current?.persistenceFault).toBe(true);
  expect(current?.persistenceFaultScope).toBe('turn');
  expect(current?.state).toBe('idle');
  expect(current?.incompleteTurns.has('turn_42')).toBe(true);
});

test('session persistence failure sets state to failed and marks fault', async () => {
  await render('conversation_1');
  const failureHandler = mocks.onHarnessPersistenceFailure.mock.calls[0]?.[0] as (
    failure: { conversationId: string; execTurnId: string | null; category: string; scope: string }
  ) => void;

  await act(async () => {
    failureHandler({
      conversationId: 'conversation_1',
      execTurnId: 'turn_fatal',
      category: 'event_persistence',
      scope: 'session',
    });
  });

  expect(current?.persistenceFault).toBe(true);
  expect(current?.persistenceFaultScope).toBe('session');
  expect(current?.state).toBe('failed');
  expect(current?.incompleteTurns.has('turn_fatal')).toBe(true);
});

test('re-reads the conversation when core health returns, so a turn that ended during a restart stops showing as working', async () => {
  const items = [item('item_1', 7)];
  mocks.getHarnessConversationPageBefore.mockResolvedValue(snapshot('conversation_1', items));
  mocks.getHarnessConversationSnapshot.mockResolvedValue(snapshot('conversation_1', items));
  await render('conversation_1', snapshot('conversation_1', items));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(current?.state).toBe('working');
  const healthCalls = mocks.on.mock.calls.filter(([name]) => name === 'service:health');
  expect(healthCalls).toHaveLength(1);
  const onHealth = healthCalls[0]?.[1] as (health: { service: string; state: string }) => void;
  const settled = snapshot('conversation_1', items);
  settled.binding.state = 'idle';
  mocks.getHarnessConversationSnapshot.mockResolvedValue(settled);
  mocks.getHarnessConversationSnapshot.mockClear();

  await act(async () => { onHealth({ service: 'audio', state: 'healthy' }); await Promise.resolve(); });
  await act(async () => { onHealth({ service: 'core', state: 'recovering' }); await Promise.resolve(); });
  expect(mocks.getHarnessConversationSnapshot).not.toHaveBeenCalled();

  await act(async () => { onHealth({ service: 'core', state: 'healthy' }); await Promise.resolve(); await Promise.resolve(); });
  expect(mocks.getHarnessConversationSnapshot).toHaveBeenCalledWith('conversation_1', 7);
  expect(current?.state).toBe('idle');
});
