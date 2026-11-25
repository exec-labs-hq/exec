import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { VoiceTranscriptPayload } from '../../../../platform/tauri/event-contract.js';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import { useVoiceTranscriptDelivery } from '../useVoiceTranscriptDelivery.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  listener: null as null | ((payload: VoiceTranscriptPayload) => void),
  update: vi.fn(async () => undefined),
  runAdmitted: vi.fn(async () => undefined),
}));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: async (_name: string, listener: (payload: VoiceTranscriptPayload) => void) => {
    mocks.listener = listener;
    return () => { mocks.listener = null; };
  },
}));
vi.mock('../../../../platform/tauri/voice.js', () => ({ voiceDelegationUpdate: mocks.update }));
vi.mock('../voice-admission.js', () => ({ runAdmittedTurn: mocks.runAdmitted }));

const chat = {
  kind: 'chat', id: 'tab', sessionId: 'chat-1', harnessId: 'codex', selectedModelId: 'gpt-5', threadId: 't',
} as unknown as WorkspaceTab;
const terminal = { kind: 'terminal', id: 'term' } as unknown as WorkspaceTab;

const firstCall = (): unknown => (mocks.runAdmitted.mock.calls as unknown[][])[0]![0];
const admit = vi.fn();
const ensure = vi.fn(async () => ({ ready: true }));
const submit = vi.fn(async () => undefined);
const fail = vi.fn();
const openConversation = vi.fn();
let root: ReturnType<typeof createRoot>;
let host: HTMLElement;

const teaching = { begin: vi.fn(async () => undefined), settled: vi.fn(async () => undefined), finish: vi.fn(async () => undefined) };

let delivery: ReturnType<typeof useVoiceTranscriptDelivery> | null = null;

const showLesson = vi.fn();

function Probe({ tab, live = true, pinnedSessionId }: { tab: WorkspaceTab | null; live?: boolean; pinnedSessionId?: string }): null {
  delivery = useVoiceTranscriptDelivery({
    callLive: live,
    pinnedSessionId,
    ...(pinnedSessionId ? { admitDictation: admit } : {}),
    admit,
    composerOwnerTab: tab,
    ensureHarnessSession: ensure,
    teaching,
    onLesson: showLesson,
    onOpenConversation: openConversation,
    setComposerSendFailure: fail,
    submitHarnessText: submit,
  });
  return null;
}

async function mount(tab: WorkspaceTab | null, live = true, pinnedSessionId?: string): Promise<void> {
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => { root.render(<Probe tab={tab} live={live} pinnedSessionId={pinnedSessionId} />); });
}
const say = async (payload: Partial<VoiceTranscriptPayload>): Promise<void> => {
  await act(async () => {
    mocks.listener?.({ messageId: 'm1', text: 'hello', createdAt: 1, ...payload });
    await Promise.resolve();
  });
};

beforeEach(() => { vi.clearAllMocks(); admit.mockResolvedValue({ sessionId: 'home-task', submit: async () => undefined }); });
afterEach(async () => { await act(async () => { root.unmount(); }); });

test('a spoken request is admitted from anywhere, even with no chat on screen', async () => {
  await mount(null);
  await say({ delegationId: 'd1', text: 'plan my week' });
  expect(mocks.runAdmitted).toHaveBeenCalledTimes(1);
  const { admit: run } = firstCall() as { admit: () => Promise<unknown> };
  await run();
  expect(admit).toHaveBeenCalledWith('plan my week', undefined);
  expect(ensure).not.toHaveBeenCalled();
});

const drawing = { path: '/Users/me/exec/overlay-drawings/drawing-1.jpg', app: 'Cursor', window: 'auth.ts', display: 'display 1 of 2' };

test('a request spoken with a drawn-on picture hands the agent a note about it, not the chat', async () => {
  await mount(null);
  await say({ delegationId: 'd1', text: 'fix this', drawing });
  const { admit: run } = firstCall() as { admit: () => Promise<unknown> };
  await run();
  const [text, note] = admit.mock.calls[0] as [string, string];
  expect(text).toBe('fix this');
  expect(note).toContain('/Users/me/exec/overlay-drawings/drawing-1.jpg');
  expect(note).toContain('Cursor, "auth.ts", display 1 of 2');
});

test('a request spoken with no drawing carries no note', async () => {
  await mount(null);
  await say({ delegationId: 'd1', text: 'fix this', drawing: null });
  const { admit: run } = firstCall() as { admit: () => Promise<unknown> };
  await run();
  expect(admit.mock.calls[0]![1]).toBeUndefined();
});

test('the Console is handed the way to show a lesson to the request it began in, on spoken requests only', async () => {
  await mount(null);
  await say({ delegationId: 'd1', messageId: 'spoken' });
  const { onLesson } = firstCall() as { onLesson: (conversationId: string) => void };
  onLesson('home-task');
  expect(showLesson).toHaveBeenCalledWith('home-task');

  await say({ messageId: 'typed' });
  expect(mocks.runAdmitted).toHaveBeenCalledTimes(1);
});

test('a terminal in front does not stop a spoken request either', async () => {
  await mount(terminal);
  await say({ delegationId: 'd1' });
  expect(mocks.runAdmitted).toHaveBeenCalledTimes(1);
});

test('the same transcript is delivered once, and a different one is delivered too', async () => {
  await mount(chat);
  await say({ delegationId: 'd1', messageId: 'same' });
  await say({ delegationId: 'd1', messageId: 'same' });
  await say({ delegationId: 'd2', messageId: 'other' });
  expect(mocks.runAdmitted).toHaveBeenCalledTimes(2);
});

test('blank text is ignored', async () => {
  await mount(chat);
  await say({ delegationId: 'd1', text: '   ' });
  expect(mocks.runAdmitted).not.toHaveBeenCalled();
});

test('a failure while the voice is gone is not an error', async () => {
  mocks.update.mockRejectedValueOnce(new Error('closed'));
  await mount(chat);
  await say({ delegationId: 'd1' });
  const { report } = firstCall() as { report: (k: string, t: string) => void };
  expect(() => report('done', 'ok')).not.toThrow();
  await act(async () => { await Promise.resolve(); });
  expect(mocks.update).toHaveBeenCalledWith('d1', 'done', 'ok');
});

test('plain dictation still types into the chat on screen and never goes through admission', async () => {
  await mount(chat);
  await say({ text: 'rename the file' });
  expect(mocks.runAdmitted).not.toHaveBeenCalled();
  expect(ensure).toHaveBeenCalledWith({ conversationId: 'chat-1', harnessId: 'codex', modelId: 'gpt-5' });
  expect(submit).toHaveBeenCalledWith('rename the file', [], 'rename the file', { ready: true });
});

test('plain dictation with no chat on screen goes nowhere', async () => {
  await mount(terminal);
  await say({ text: 'rename the file' });
  expect(ensure).not.toHaveBeenCalled();
  expect(mocks.runAdmitted).not.toHaveBeenCalled();
});

test('a dictation that cannot be sent keeps the words for the person', async () => {
  submit.mockRejectedValueOnce(new Error('offline'));
  await mount(chat);
  await say({ text: 'rename the file' });
  await act(async () => { await Promise.resolve(); });
  expect(fail).toHaveBeenCalledTimes(1);
  const update = fail.mock.calls[0]![0] as (current: null) => { text: string; id: number };
  expect(update(null)).toMatchObject({ text: 'rename the file', id: 1 });
});

/** Say a request and run its admission, as the voice runtime would, so the conversation it went to is known. */
const admitted = async (call: number, sessionId: string): Promise<void> => {
  admit.mockResolvedValueOnce({ sessionId, submit: async () => undefined });
  const { admit: run } = (mocks.runAdmitted.mock.calls as unknown[][])[call]![0] as { admit: () => Promise<unknown> };
  await act(async () => { await run(); });
};

test('Open Exec shows the conversation the spoken request went to, wherever it was sent', async () => {
  await mount(null);
  await say({ delegationId: 'd1', messageId: 'a' });
  await admitted(0, 'task-9');
  await act(async () => { delivery?.openRequest(); });
  expect(openConversation.mock.calls).toEqual([['task-9']]);
});

test('before any request there is nothing to open, so Open Exec only shows the Console', async () => {
  await mount(chat);
  await act(async () => { delivery?.openRequest(); });
  expect(openConversation).not.toHaveBeenCalled();
});

test('a newer request moves the target, and a request that could not start does not', async () => {
  await mount(null);
  await say({ delegationId: 'd1', messageId: 'a' });
  await admitted(0, 'task-1');
  await say({ delegationId: 'd2', messageId: 'b' });
  await admitted(1, 'task-2');
  await say({ delegationId: 'd3', messageId: 'c' });
  admit.mockRejectedValueOnce(new Error('no agent'));
  const { admit: failing } = (mocks.runAdmitted.mock.calls as unknown[][])[2]![0] as { admit: () => Promise<unknown> };
  await act(async () => { await failing().catch(() => undefined); });
  await act(async () => { delivery?.openRequest(); });
  expect(openConversation.mock.calls).toEqual([['task-2']]);
});

test('the target is forgotten when the call ends, so the next call starts with none', async () => {
  await mount(null);
  await say({ delegationId: 'd1', messageId: 'a' });
  await admitted(0, 'task-1');
  await act(async () => { root.render(<Probe tab={null} live={false} />); });
  await act(async () => { delivery?.openRequest(); });
  expect(openConversation).not.toHaveBeenCalled();
});

test('a conversation that cannot be opened is left to the opener to report, and never throws', async () => {
  openConversation.mockRejectedValueOnce(new Error('gone'));
  await mount(null);
  await say({ delegationId: 'd1', messageId: 'a' });
  await admitted(0, 'task-1');
  await act(async () => { delivery?.openRequest(); await Promise.resolve(); });
  expect(openConversation).toHaveBeenCalledTimes(1);
});


test('a scoped editor call drops stale transcripts from other or unbound sessions', async () => {
  await mount(chat, true, 'editor-session');
  await say({ messageId: 'older', delegationId: 'd0', conversationId: 'old-session' });
  await say({ messageId: 'unbound', text: 'from elsewhere', conversationId: null });
  expect(mocks.runAdmitted).not.toHaveBeenCalled();
  expect(admit).not.toHaveBeenCalled();
  expect(ensure).not.toHaveBeenCalled();

  await say({ messageId: 'ours', text: 'edit this video', conversationId: 'editor-session' });
  expect(admit).toHaveBeenCalledExactlyOnceWith('edit this video');
  await say({ messageId: 'ours-spoken', delegationId: 'd1', conversationId: 'editor-session' });
  expect(mocks.runAdmitted).toHaveBeenCalledOnce();
});
