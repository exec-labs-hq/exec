import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessConversationSnapshot } from '../../../../../entities/harness/model/conversation.js';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { HarnessThreadView } from '../HarnessThreadView.js';

const mocks = vi.hoisted(() => ({
  snapshot: vi.fn(), page: vi.fn(), event: vi.fn(), failure: vi.fn(), resync: vi.fn(),
}));
vi.mock('../../../../../platform/tauri/harness/events.js', () => ({
  onHarnessEvent: mocks.event, onHarnessPersistenceFailure: mocks.failure, onHarnessResynchronise: mocks.resync,
}));
vi.mock('../../../../../platform/tauri/harness/snapshots.js', () => ({
  getHarnessConversationSnapshot: mocks.snapshot, getHarnessConversationPageBefore: mocks.page,
  getHarnessItemContentBlocks: vi.fn(),
}));

const thinking = 'Counting the domino tilings of a 2x8 board.';
let host: HTMLDivElement;
let root: Root;
let current: HarnessConversationSnapshot;
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
let now: number;
let scrollTop: number;
let scrollTo: ReturnType<typeof vi.fn>;

function item(id: string, sequence: number, kind: 'user_message' | 'assistant_message'): HarnessLedgerItem {
  return {
    id, sequence, source: kind === 'user_message' ? 'user' : 'harness', kind,
    turnId: 'turn-1', parentItemId: null,
    textContent: 'Explain this change.',
    payloadJson: kind === 'assistant_message' ? JSON.stringify({ itemId: 'message-1' }) : null,
    contentSha256: null, createdAt: 1, contentBlocks: [], contentBlocksTruncated: false,
  };
}

function snapshot(conversationId = 'conversation-1'): HarnessConversationSnapshot {
  return {
    binding: {
      id: conversationId, threadId: 'thread-1', title: 'Scroll completion', harnessId: 'codex',
      nativeSessionId: 'native-1', selectedModelId: null, adapterVersion: '1', state: 'working',
      lastSequence: 1, createdAt: 1, updatedAt: 1,
    },
    items: [item('user-1', 1, 'user_message')], turns: [], tasks: [],
  };
}

async function render(): Promise<void> {
  await act(async () => root.render(
    <HarnessThreadView conversationId={current.binding.id} initialSnapshot={current} />,
  ));
}

async function advanceFrames(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    now += 50;
    const callbacks = [...frames.values()];
    frames.clear();
    await act(async () => callbacks.forEach(callback => callback(now)));
  }
}

async function emit(kind: 'reasoning_delta' | 'message_delta', text: string): Promise<void> {
  await act(async () => mocks.event.mock.calls.at(-1)?.[0]({
    eventId: `${kind}-${text}`, sessionId: current.binding.id, execTurnId: 'turn-1', sequence: 2, at: 2,
    event: { kind, itemId: 'reasoning-1', text },
  }));
}

function scroller(): HTMLDivElement {
  return host.querySelector<HTMLDivElement>('.thread-scroller')!;
}

function responses(): NodeListOf<HTMLDivElement> {
  return host.querySelectorAll<HTMLDivElement>('[role="document"]');
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  current = snapshot();
  mocks.snapshot.mockImplementation(async (_conversationId: string, afterSequence: number) => ({
    ...current, items: current.items.filter(entry => entry.sequence > afterSequence),
  }));
  mocks.page.mockImplementation(async () => current);
  for (const listen of [mocks.event, mocks.failure, mocks.resync]) listen.mockResolvedValue(vi.fn());
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  frames = new Map();
  nextFrame = 0;
  now = 0;
  scrollTop = 1_400;
  scrollTo = vi.fn(({ top }: ScrollToOptions) => { scrollTop = Math.min(top ?? 0, 1_400); });
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
    const id = ++nextFrame;
    frames.set(id, callback);
    return id;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id); });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});


test('live reasoning from the host shows as a Thinking block, and its saved item shows as Thought', async () => {
  await render();
  await emit('reasoning_delta', thinking);
  await advanceFrames(2);
  expect(host.textContent).toContain('Thinking');
  expect(host.textContent).toContain('Counting');

  current = {
    ...current,
    items: [...current.items, {
      id: 'saved-1', sequence: 2, source: 'harness', kind: 'activity', turnId: 'turn-1', parentItemId: null,
      textContent: null,
      payloadJson: JSON.stringify({ itemId: 'reasoning-1', semanticType: 'assistant.reasoning' }),
      contentSha256: null, createdAt: 2, contentBlocksTruncated: false,
      contentBlocks: [{
        id: 'block-1', ordinal: 0, kind: 'reasoning', mediaType: 'text/plain', byteCount: thinking.length,
        storage: { kind: 'inline_text', text: thinking },
      }] as never,
    }],
    turns: [{
      id: 'turn-1', userItemId: 'user-1', ordinal: 1, lifecycleState: null, terminalState: null,
      terminalAssistantContract: null, outputDisposition: null,
    }] as never,
  };
  await act(async () => mocks.resync.mock.calls.at(-1)?.[0](current.binding.id));
  await advanceFrames(2);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
  expect(host.textContent).toContain('Thought');
  expect(host.textContent).not.toContain('Thinking');
});
