import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessEventEnvelope } from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessConversationSnapshot } from '../../../../../entities/harness/model/conversation.js';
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

function workingSnapshot(conversationId: string): HarnessConversationSnapshot {
  return {
    binding: {
      id: conversationId,
      threadId: 'thread_1',
      title: 'Conversation',
      harnessId: 'pi',
      nativeSessionId: 'native_1',
      selectedModelId: 'model_1',
      adapterVersion: '1',
      state: 'working',
      lastSequence: 0,
      createdAt: 1,
      updatedAt: 1,
    },
    items: [],
    turns: [],
    tasks: [],
  };
}

let host: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof useConversationSync> | null = null;
let listeners: Array<(event: HarnessEventEnvelope) => void> = [];

function Probe({ conversationId }: { conversationId: string }): React.JSX.Element {
  const atLatestRef = useRef(true);
  current = useConversationSync({ conversationId, atLatestRef });
  return <span>{current.deltaTails.map((tail) => tail.text).join('')}</span>;
}

const emit = (envelope: HarnessEventEnvelope): void => {
  for (const listener of [...listeners]) listener(envelope);
};

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  listeners = [];
  current = null;
  mocks.getHarnessConversationPageBefore.mockImplementation(async (id: string) => workingSnapshot(id));
  mocks.getHarnessConversationSnapshot.mockImplementation(async (id: string) => workingSnapshot(id));
  mocks.onHarnessEvent.mockImplementation(async (handler: (event: HarnessEventEnvelope) => void) => {
    listeners.push(handler);
    return () => {
      listeners = listeners.filter((entry) => entry !== handler);
    };
  });
  mocks.onHarnessResynchronise.mockResolvedValue(() => undefined);
  mocks.onHarnessPersistenceFailure.mockResolvedValue(() => undefined);
  mocks.on.mockResolvedValue(() => undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

test('mounting a streaming conversation mid-turn preserves the opening exec-ui fence and releases buffer on turn end', async () => {
  await act(async () => {
    root.render(<Probe conversationId="chat-a" />);
    await Promise.resolve();
    await Promise.resolve();
  });

  // While viewing chat-a, chat-b begins streaming a lesson in the background.
  await act(async () => {
    emit({
      eventId: 'ev-1',
      sessionId: 'chat-b',
      execTurnId: 'turn-b1',
      sequence: 1,
      at: 1,
      event: { kind: 'turn', status: 'started', nativeTurnId: 'nb1' },
    } as HarnessEventEnvelope);
    emit({
      eventId: 'ev-2',
      sessionId: 'chat-b',
      execTurnId: 'turn-b1',
      sequence: 2,
      at: 2,
      event: { kind: 'message_delta', itemId: 'msg-b1', text: 'Here is the lesson.\n\n```exec-ui\n<lesson title="Magnets">' },
    } as HarnessEventEnvelope);
  });

  // Console switches to chat-b mid-turn (e.g. via onLesson) and receives the rest of the scene.
  await act(async () => {
    root.render(<Probe conversationId="chat-b" />);
    await Promise.resolve();
    await Promise.resolve();
  });
  await act(async () => {
    emit({
      eventId: 'ev-3',
      sessionId: 'chat-b',
      execTurnId: 'turn-b1',
      sequence: 3,
      at: 3,
      event: { kind: 'message_delta', itemId: 'msg-b1', text: '\n<scene say="Opposite poles attract."><text>N-S</text></scene>' },
    } as HarnessEventEnvelope);
    await vi.advanceTimersByTimeAsync(16);
  });

  const combined = current?.deltaTails[0]?.text ?? '';
  expect(combined).toContain('```exec-ui\n<lesson title="Magnets">');
  expect(combined).toContain('<scene say="Opposite poles attract.">');

  // Turn completes -> buffer is released, so a subsequent remount starts clean.
  await act(async () => {
    emit({
      eventId: 'ev-4',
      sessionId: 'chat-b',
      execTurnId: 'turn-b1',
      sequence: 4,
      at: 4,
      event: { kind: 'turn', status: 'completed', nativeTurnId: 'nb1' },
    } as HarnessEventEnvelope);
  });
  await act(async () => {
    root.render(<Probe conversationId="chat-a" />);
    await Promise.resolve();
  });
  await act(async () => {
    root.render(<Probe conversationId="chat-b" />);
    await Promise.resolve();
  });
  expect(current?.deltaTails).toEqual([]);
});
