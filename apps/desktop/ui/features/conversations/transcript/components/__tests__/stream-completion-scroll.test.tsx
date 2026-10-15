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

const answer = 'This response was streamed before its durable completion arrived.';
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
    textContent: kind === 'user_message' ? 'Explain this change.' : answer,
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

async function emit(kind: 'message_delta' | 'message_completed'): Promise<void> {
  await act(async () => mocks.event.mock.calls.at(-1)?.[0]({
    eventId: kind, sessionId: current.binding.id, execTurnId: 'turn-1', sequence: 2, at: 2,
    event: { kind, itemId: 'message-1', text: answer },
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

async function streamThenReadAway(): Promise<HTMLDivElement> {
  await render();
  Object.defineProperties(scroller(), {
    scrollHeight: { configurable: true, get: () => 2_000 },
    clientHeight: { configurable: true, get: () => 600 },
    scrollTop: { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = value; } },
    scrollTo: { configurable: true, value: scrollTo },
  });
  await emit('message_delta');
  await advanceFrames(20);
  expect(responses()).toHaveLength(1);
  expect(responses()[0]?.textContent).toBe(answer);
  const liveResponse = responses()[0]!;
  scrollTop = 1_000;
  await act(async () => scroller().dispatchEvent(new Event('scroll', { bubbles: true })));
  scrollTo.mockClear();
  return liveResponse;
}

test('completion while reading away retains the response until Jump installs its durable replacement', async () => {
  const liveResponse = await streamThenReadAway();
  current = {
    ...current,
    binding: { ...current.binding, state: 'idle', lastSequence: 2 },
    items: [...current.items, item('saved-assistant-1', 2, 'assistant_message')],
  };
  await emit('message_completed');
  await advanceFrames(3);
  expect(responses()).toHaveLength(1);
  expect(responses()[0]).toBe(liveResponse);
  expect(responses()[0]?.textContent).toBe(answer);
  expect(scrollTop).toBe(1_000);
  expect(scrollTo).not.toHaveBeenCalled();

  const jump = [...host.querySelectorAll('button')].find(button => button.textContent === 'Jump to latest (1)');
  expect(jump, 'the completed durable item is buffered while reading away').toBeDefined();
  await act(async () => jump?.click());
  expect(responses()).toHaveLength(1);
  expect(responses()[0]?.textContent).toBe(answer);
  expect(responses()[0]).not.toBe(liveResponse);
  expect(liveResponse.isConnected).toBe(false);
  expect(host.querySelector('[aria-live="polite"] .text-transcript[aria-live="polite"]')).toBeNull();
  expect([...host.querySelectorAll('button')].some(button => button.textContent?.startsWith('Jump to latest'))).toBe(false);
});

test('switching conversation clears an away response and ignores events for the previous conversation', async () => {
  await streamThenReadAway();
  current = snapshot('conversation-2');
  await render();
  expect(responses()).toHaveLength(0);
  await act(async () => mocks.event.mock.calls.at(-1)?.[0]({
    eventId: 'late-old-delta', sessionId: 'conversation-1', execTurnId: 'turn-1', sequence: 3, at: 3,
    event: { kind: 'message_delta', itemId: 'message-1', text: 'Late private text.' },
  }));
  await advanceFrames(3);
  expect(responses()).toHaveLength(0);
  expect(host.textContent).not.toContain(answer);
  expect(host.textContent).not.toContain('Late private text.');
});
