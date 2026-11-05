import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessConversationSnapshot } from '../../../entities/harness/model/conversation.js';
import { TaskComposer, type TaskComposerProps } from '../components/TaskComposer.js';
import { LiveTaskChat } from '../components/LiveTaskChat.js';
import { chatView, item, personalRun, piDelegate, ports, worker } from './personal-chat-fixture.js';

vi.mock('../../conversations/transcript/public.js', async () => (await import('./personal-chat-mocks.js')).transcriptMock());
vi.mock('../../orchestration/public.js', async () => ({
  ...(await (await import('./personal-chat-mocks.js')).orchestrationMock()),
  useConversationSwarm: () => undefined,
}));
vi.mock('../../conversations/composer/components/public.js', () => ({
  HarnessComposer: ({ isUnavailable }: { isUnavailable: boolean }) => <button disabled={isUnavailable}>Send</button>,
}));
const messages = { messages: [], refresh: () => undefined };
vi.mock('../../orchestration/runtime/useOrchestrationMessages.js', () => ({ useOrchestrationMessages: () => messages }));
vi.mock('../../orchestration/api/messages.js', () => ({ orchestrationSendMessage: vi.fn() }));

let root: Root;
let host: HTMLDivElement;
const archived = {
  binding: { id: 'personal', harnessId: 'codex', selectedModelId: null }, readOnly: true,
} as HarnessConversationSnapshot;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.clearAllMocks(); });

test('native read-only history disables the existing task composer', async () => {
  const props = {
    scopeId: 'scope', layout: 'docked', reuseActiveConversation: true,
    accountId: 'account', activeTaskConversationId: 'personal', activeTaskSnapshot: archived,
    activeTaskReady: undefined, activeTaskConversationState: 'closed', storageStalled: false,
  } as TaskComposerProps;
  await act(async () => root.render(<TaskComposer {...props} />));
  expect(host.querySelector('button')!.disabled).toBe(true);
});

test('read-only history keeps worker context visible without offering work mutations', async () => {
  ports.run.mockReturnValue(personalRun([worker('w_a', 'root', { title: 'Research', liveness: 'working' })]));
  ports.view.mockReturnValue(chatView([
    item('u', 1, 'user_message', 'Research the options'), piDelegate('delegate', 2, ['w_a']),
  ]));
  await act(async () => root.render(<LiveTaskChat conversationId="personal" purpose="personal"
    initialSnapshot={archived} worktreePath={null} bottomInset={0} onViewChanges={vi.fn()}
    onReviewChanges={vi.fn()} onReconnect={vi.fn()} onStartNewChat={vi.fn()}
    onStateChange={vi.fn()} onCompose={vi.fn()} />));
  expect(host.textContent).toContain('Research');
  expect(host.querySelector('[aria-label="Stop Research"]')).toBeNull();
  expect(host.querySelector('[aria-label="Steer Research"]')).toBeNull();
});

test('an unanswered historical question remains readable without an answer action', async () => {
  ports.run.mockReturnValue(null);
  const request = { kind: 'question', nativeRequestId: 'native-1', prompt: 'Which color?', choices: ['Blue'] };
  const pending = new Map([['q', { kind: 'question', itemId: 'q', request }]]);
  ports.view.mockReturnValue(chatView([
    item('u', 1, 'user_message', 'Pick a color'),
    item('q', 2, 'question', null, { payloadJson: JSON.stringify(request) }),
  ], { decisionsByItemId: pending }));
  await act(async () => root.render(<LiveTaskChat conversationId="personal" purpose="personal"
    initialSnapshot={archived} worktreePath={null} bottomInset={0} onViewChanges={vi.fn()}
    onReviewChanges={vi.fn()} onReconnect={vi.fn()} onStartNewChat={vi.fn()}
    onStateChange={vi.fn()} onCompose={vi.fn()} />));
  expect(host.textContent).toContain('Which color?');
  expect([...host.querySelectorAll('button')].some((button) => button.textContent?.startsWith('Answer'))).toBe(false);
  expect(ports.respond).not.toHaveBeenCalled();
});
