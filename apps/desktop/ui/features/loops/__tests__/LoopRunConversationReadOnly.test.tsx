import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import type { HarnessLedgerItem } from '../../../entities/harness/model/ledger.js';
import { HarnessThreadView } from '../../conversations/transcript/public.js';
import { LoopRunConversation } from '../components/LoopRunConversation.js';

const mocks = vi.hoisted(() => ({ respond: vi.fn(), snapshot: vi.fn() }));
vi.mock('../../../platform/tauri/harness/sessions.js', () => ({ respondToHarnessRequest: mocks.respond }));
vi.mock('../../../platform/tauri/harness/snapshots.js', () => ({
  getHarnessConversationPageBefore: mocks.snapshot,
  getHarnessConversationSnapshot: mocks.snapshot,
}));
vi.mock('../../../platform/tauri/harness/events.js', () => ({
  onHarnessEvent: async () => () => undefined,
  onHarnessPersistenceFailure: async () => () => undefined,
  onHarnessResynchronise: async () => () => undefined,
}));
vi.mock('../../../platform/tauri/events.js', () => ({ on: async () => () => undefined }));

const conversationId = 'loop-conversation';
const question = 'Which branch should I use?';
const approval = 'Run the build?';
const attachment = 'build-notes.txt';

function item(sequence: number, props: Partial<HarnessLedgerItem>): HarnessLedgerItem {
  return {
    id: `item-${sequence}`, sequence, source: 'host', kind: 'user_message', turnId: null,
    parentItemId: null, textContent: null, payloadJson: null, contentSha256: null, createdAt: sequence,
    contentBlocks: [], contentBlocksTruncated: false, ...props,
  };
}

const snapshot: HarnessConversationSnapshot = {
  binding: {
    id: conversationId, threadId: 'thread-1', title: 'Run conversation', harnessId: 'pi',
    nativeSessionId: 'session-1', selectedModelId: null, adapterVersion: null,
    state: 'idle', lastSequence: 3, createdAt: 1, updatedAt: 3,
  },
  items: [
    item(1, {
      source: 'user', turnId: 'turn-1',
      textContent: `Attached 1 file:\n/repo/${attachment}\n\nCheck the build.`,
    }),
    item(2, {
      kind: 'approval_request', turnId: 'turn-1',
      payloadJson: JSON.stringify({
        kind: 'approval_request', nativeRequestId: 'approval-1', title: approval,
        summary: 'npm run build', options: [{ id: 'allow', label: 'Allow once', allows: true }],
      }),
    }),
    item(3, {
      kind: 'question',
      payloadJson: JSON.stringify({ kind: 'question', nativeRequestId: 'question-1', prompt: question }),
    }),
  ],
  turns: [],
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  mocks.snapshot.mockResolvedValue(snapshot);
  mocks.respond.mockResolvedValue(undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function tryToApprove(): Promise<void> {
  await act(async () => host.querySelector<HTMLButtonElement>('button[role="radio"]')?.click());
  const submit = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Continue');
  await act(async () => submit?.click());
}

test('a Run conversation exposes pending requests as status and cannot submit a decision', async () => {
  await act(async () => root.render(<LoopRunConversation conversationId={conversationId} />));

  expect(host.textContent).toContain(approval);
  expect(host.textContent).toContain(question);
  await tryToApprove();
  expect(mocks.respond).not.toHaveBeenCalled();
  const statuses = [...host.querySelectorAll('[role="status"]')].map((status) => status.textContent);
  expect(statuses).toEqual(expect.arrayContaining([expect.stringContaining(approval), expect.stringContaining(question)]));
  expect(host.querySelector('button, [role="radio"], input, textarea')).toBeNull();
});

test('the Run disclosure names a focusable scroll region with static attachment metadata', async () => {
  await act(async () => root.render(<LoopRunConversation conversationId={conversationId} />));

  expect(host.querySelector('h1')).toBeNull();
  const region = host.querySelector<HTMLDivElement>('[role="region"]')!;
  expect(region).not.toBeNull();
  expect(document.getElementById(region.getAttribute('aria-labelledby') ?? '')?.textContent).toBe('Conversation');
  expect(region.tabIndex).toBe(0);
  region.focus();
  expect(document.activeElement).toBe(region);
  expect(region.textContent).toContain(attachment);
  expect(region.querySelector('[aria-label^="Open attachment"]')).toBeNull();
});

test('a live transcript still submits an explicitly confirmed approval', async () => {
  await act(async () => root.render(<HarnessThreadView conversationId={conversationId} />));

  expect(host.querySelector('h1')?.textContent).toBe('Coding conversation');
  await tryToApprove();
  expect(mocks.respond).toHaveBeenCalledWith(conversationId, 'approval-1', { decision: 'allow', allow: true });
});
