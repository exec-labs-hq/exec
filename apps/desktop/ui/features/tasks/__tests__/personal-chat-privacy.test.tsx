import { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { notifyArtifactChange } from '../../artifacts/runtime/artifact-changes.js';
import type { PersonalResource, WorkerView } from '../../orchestration/public.js';
import type { PersonalResourceOpenPort } from '../model/personal-types.js';
import { SECRET, spilledDelegate } from '../model/__tests__/personal-fixtures.js';
import { projectPersonalContent } from '../model/personal-projection.js';
import { serializePersonalContent } from '../model/personal-serialize.js';
import { chatView, item, mountChat, personalRun, piDelegate, ports, worker } from './personal-chat-fixture.js';

vi.mock('../../conversations/transcript/public.js', async () => (await import('./personal-chat-mocks.js')).transcriptMock());
vi.mock('../../orchestration/public.js', async () => (await import('./personal-chat-mocks.js')).orchestrationMock());
const stableMessages = { messages: [], refresh: () => undefined };
vi.mock('../../orchestration/runtime/useOrchestrationMessages.js', () => ({ useOrchestrationMessages: () => stableMessages }));
vi.mock('../../orchestration/api/messages.js', () => ({ orchestrationSendMessage: vi.fn() }));

let cleanup = async () => {};
afterEach(async () => { await cleanup(); vi.clearAllMocks(); });
beforeEach(() => ports.run.mockReturnValue(null));

const resource = { resourceId: 'res-1', kind: 'artifact', title: 'Product comparison', version: 'v1', state: 'saved' } satisfies PersonalResource;
const ready = (extra: Partial<WorkerView> = {}) => worker('w_a', 'root', { title: 'Comparison', liveness: 'ready', generation: 2, latestReportSource: 'explicit',
  personalReceipt: { generation: 2, reportRevision: 4, source: 'explicit', status: 'ready', declaredArtifacts: 1, resolvedArtifacts: 1, resources: [resource] }, ...extra });

function scenario() {
  const attach = 'Attached 1 file:\n/tmp/brief.pdf\n\nCompare these';
  return [
    item('u1', 1, 'user_message', attach),
    item('tool', 2, 'activity', SECRET, { payloadJson: JSON.stringify({ itemId: 'tool-1', label: 'shell_command', detail: SECRET }) }),
    item('reason', 3, 'activity', SECRET, { payloadJson: JSON.stringify({ itemId: 'r1', semanticType: 'assistant.reasoning' }) }),
    item('inj', 4, 'user_message', SECRET, { contentOrigin: 'system_generated' }),
    { ...item('nested', 5, 'assistant_message', SECRET), parentItemId: 'worker-call' },
    { ...item('host', 6, 'assistant_message', SECRET), source: 'host' as const },
    piDelegate('call-1', 7, ['w_a', 'w_foreign']),
    spilledDelegate('call-2', 8, ['w_a']),
    item('a1', 9, 'assistant_message', 'Here is the plan:\n```json\n{"ok":true}\n```\n```js\nconst answer = 42;\n```'),
  ];
}

test('S14: DOM, copy sources, export and notice text never contain tool, reasoning, injected or worker chatter', async () => {
  const items = scenario();
  ports.run.mockReturnValue(personalRun([ready()]));
  ports.view.mockReturnValue(chatView(items, { visibleTails: [
    { conversationId: 'personal', execTurnId: 't', itemId: 'tool-1', text: SECRET },
    { conversationId: 'personal', execTurnId: 't', itemId: 'r1', reasoning: true, text: SECRET },
    { conversationId: 'worker', execTurnId: 't', itemId: 'foreign', text: SECRET },
    { conversationId: 'personal', execTurnId: 't', itemId: 'live', text: 'Almost done' }] }));
  const state = await mountChat(); cleanup = state.unmount;
  expect(state.host.textContent).not.toContain(SECRET);
  expect(state.host.textContent).not.toContain('w_foreign');
  expect(state.host.textContent).toContain('"ok":true');
  expect(state.host.textContent).toContain('const answer = 42;');
  expect(state.host.textContent).toContain('Almost done');
  expect(state.host.textContent).toContain('Compare these');
  expect(state.host.textContent).toContain('Attachment brief.pdf');
  expect(state.host.querySelectorAll('[data-worker-id="w_a"]')).toHaveLength(1);
  expect(state.host.querySelectorAll('[data-result-id="res-1"]')).toHaveLength(1);
  const content = projectPersonalContent(items, { conversationId: 'personal', run: personalRun([ready()]) });
  const exported = serializePersonalContent(content);
  const notice = serializePersonalContent(content.slice(-1));
  for (const text of [exported, notice]) { expect(text).not.toContain(SECRET); expect(text).not.toContain('w_foreign'); }
  expect(notice).toContain('"ok":true');
  expect(state.host.textContent).not.toContain('Copy conversation');
  // A reply is still streaming, so no reply carries the footer yet.
  expect(state.host.querySelectorAll('[data-footer]')).toHaveLength(0);
});

test('the work group sits at the delegate result, between the surrounding messages', async () => {
  ports.run.mockReturnValue(personalRun([ready()]));
  ports.view.mockReturnValue(chatView([item('u', 1, 'user_message', 'Start'), piDelegate('c', 2, ['w_a']), item('a', 3, 'assistant_message', 'Ready soon')]));
  const state = await mountChat(); cleanup = state.unmount;
  const text = state.host.textContent!;
  expect(text.indexOf('Start')).toBeLessThan(text.indexOf('Comparison'));
  expect(text.indexOf('Comparison')).toBeLessThan(text.indexOf('Ready soon'));
});

test('Open is disabled and explained without a host port, and passes worker receipt ownership with one', async () => {
  ports.run.mockReturnValue(personalRun([ready()]));
  ports.view.mockReturnValue(chatView([piDelegate('c', 1, ['w_a'])]));
  const without = await mountChat();
  expect(without.button('Open Product comparison').disabled).toBe(true);
  expect(without.button('Open Product comparison').title).toContain('not available');
  await without.unmount();
  const onOpenResource = vi.fn<PersonalResourceOpenPort>();
  const state = await mountChat({ onOpenResource }); cleanup = state.unmount;
  await act(async () => state.button('Open Product comparison').click());
  expect(onOpenResource).toHaveBeenCalledExactlyOnceWith({ conversationId: 'personal', workerId: 'w_a', generation: 2, reportRevision: 4, resource });
});

test('the Task inventory renders outside any worker, is not duplicated, and refreshes when a draft artifact is saved', async () => {
  const other: PersonalResource = { ...resource, resourceId: 'res-2', title: 'Launch notes', state: 'draft' };
  ports.run.mockReturnValue(personalRun([ready()], { personalResources: [resource, other] }));
  ports.view.mockReturnValue(chatView([piDelegate('c', 1, ['w_a'])]));
  const state = await mountChat(); cleanup = state.unmount;
  expect(state.host.querySelectorAll('[data-result-id]')).toHaveLength(2);
  expect(state.host.querySelector('[data-worker-id="w_a"] [data-result-id="res-2"]')).toBeNull();
  expect(state.button('Open draft Launch notes').textContent).toBe('Open draft');
  expect(state.host.querySelector('[data-result-id="res-2"]')?.textContent).toContain('Artifact - Draft');
  ports.refreshRuns.mockClear();
  ports.run.mockReturnValue(personalRun([ready()], { personalResources: [resource, { ...other, state: 'saved' }] }));
  await act(async () => { notifyArtifactChange('personal'); });
  expect(ports.refreshRuns).toHaveBeenCalled();
  await state.render();
  expect(state.button('Open Launch notes').textContent).toBe('Open');
  expect(state.host.querySelector('[data-result-id="res-2"]')?.textContent).toContain('Artifact - Saved');
  expect(state.host.querySelector('[data-result-id="res-2"]')?.textContent).not.toContain('Draft');
});

test('labels an Editor result as a video while ordinary Canvas results keep their name', async () => {
  const canvas: PersonalResource = { ...resource, kind: 'canvas', title: 'Design concept', state: 'draft' };
  const video = { ...canvas, resourceId: 'res-video', title: 'Agent Relay', surface: 'editor' as const };
  ports.run.mockReturnValue(personalRun([], { personalResources: [canvas, video] }));
  ports.view.mockReturnValue(chatView([]));
  const state = await mountChat(); cleanup = state.unmount;
  expect(state.host.querySelector('[data-result-id="res-video"]')?.textContent).toContain('Video - Draft');
  expect(state.host.querySelector('[data-result-id="res-1"]')?.textContent).toContain('Canvas - Draft');
});

test('a coordinator decision uses the transcript components, answers once and then shows a receipt', async () => {
  const request = { kind: 'question', nativeRequestId: 'native-1', prompt: 'Which color?', choices: ['Blue'] };
  const pending = new Map([['q', { kind: 'question', itemId: 'q', request }]]);
  ports.respond.mockResolvedValue(undefined);
  const q = item('q', 2, 'question', null, { payloadJson: JSON.stringify(request) });
  ports.view.mockReturnValue(chatView([item('u', 1, 'user_message', 'Pick'), q], { decisionsByItemId: pending }));
  const state = await mountChat(); cleanup = state.unmount;
  await act(async () => { state.button('Answer Which color?').click(); });
  expect(ports.respond).toHaveBeenCalledExactlyOnceWith('native-1', { answer: 'Blue' });
  ports.view.mockReturnValue(chatView([item('u', 1, 'user_message', 'Pick'), q], { settledByItemId: new Map([['q', { kind: 'question', itemId: 'q', prompt: 'Which color?', answer: 'Blue' }]]) }));
  await state.render();
  expect(state.host.querySelector('[aria-label="Answered decision"]')?.textContent).toContain('Blue');
  expect(state.host.textContent).not.toContain('Answer Which color?');
});

test('attachments open through the existing transcript action', async () => {
  const items = [item('u', 1, 'user_message', 'Attached 1 file:\n/tmp/brief.pdf\n\nRead it')];
  ports.view.mockReturnValue(chatView(items));
  const state = await mountChat(); cleanup = state.unmount;
  await act(async () => state.button('Attachment brief.pdf').click());
  expect(ports.openAttachment).toHaveBeenCalledOnce();
  expect(ports.openAttachment.mock.calls[0]![0].id).toBe('u');
  expect(ports.openAttachment.mock.calls[0]![2]).toBe(0);
});

test('older history loads through the existing viewport paging and anchors move to the earliest loaded receipt', () => {
  const run = personalRun([ready()]);
  const before = projectPersonalContent([item('u', 9, 'user_message', 'later')], { conversationId: 'personal', hasOlder: true, run });
  expect(before.map((entry) => entry.kind)).toEqual(['message']);
  const after = projectPersonalContent([piDelegate('c', 3, ['w_a']), item('u', 9, 'user_message', 'later')], { conversationId: 'personal', hasOlder: false, run });
  expect(after.map((entry) => entry.kind)).toEqual(['work', 'message']);
});

test('root turn errors render sanitized error copy in PersonalTaskChat while nested worker errors and fork copy stay excluded', async () => {
  const rootError = {
    ...item('err-root', 2, 'error', 'Model "muse-ember-1.0" does not exist or you lack access [request_id=72b20019-26ea-406f-b8f2-017d3a9e5cbd].'),
    payloadJson: JSON.stringify({
      kind: 'error',
      failure: {
        code: 'native_protocol_error',
        message: 'Model "muse-ember-1.0" does not exist or you lack access [request_id=72b20019-26ea-406f-b8f2-017d3a9e5cbd].',
        retryable: true,
      },
    }),
  };
  const workerError = { ...item('err-worker', 3, 'error', SECRET), parentItemId: 'worker-call' };
  const items = [item('u1', 1, 'user_message', 'Verify the latest model released by the company Alibaba.'), rootError, workerError];
  ports.view.mockReturnValue(chatView(items, { state: 'failed' }));
  const state = await mountChat(); cleanup = state.unmount;

  expect(document.body.textContent).toContain('Model "muse-ember-1.0" does not exist or you lack access');
  expect(document.body.textContent).not.toContain(SECRET);
  expect(serializePersonalContent(projectPersonalContent(items, { conversationId: 'personal' }))).not.toContain('muse-ember-1.0');
});
