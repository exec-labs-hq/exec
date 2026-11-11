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
  complete: vi.fn(async () => undefined),
  runAdmitted: vi.fn(async () => undefined),
  ask: null as null | ((event: { text: string; conversationId?: string | null }) => void),
  open: null as null | ((event: { conversationId?: string | null; handoffId?: number }) => void),
}));
vi.mock('../../../../platform/tauri/teach.js', () => ({
  teachCompleteHandoff: mocks.complete,
  onTeachAsk: async (handler: (event: { text: string; conversationId?: string | null }) => void) => {
    mocks.ask = handler;
    return () => { mocks.ask = null; };
  },
  onTeachOpen: async (handler: (event: { conversationId?: string | null; handoffId?: number }) => void) => {
    mocks.open = handler;
    return () => { mocks.open = null; };
  },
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
const admitToConversation = vi.fn();
const ensure = vi.fn(async () => ({ ready: true }));
const submit = vi.fn(async () => undefined);
const fail = vi.fn();
const openConversation = vi.fn();
let root: ReturnType<typeof createRoot>;
let host: HTMLElement;

const teaching = { begin: vi.fn(async () => undefined), settled: vi.fn(async () => undefined), finish: vi.fn(async () => undefined) };

let delivery: ReturnType<typeof useVoiceTranscriptDelivery> | null = null;

function Probe({ tab, live = true }: { tab: WorkspaceTab | null; live?: boolean }): null {
  delivery = useVoiceTranscriptDelivery({
    callLive: live,
    admit,
    admitToConversation,
    composerOwnerTab: tab,
    ensureHarnessSession: ensure,
    teaching,
    onOpenConversation: openConversation,
    setComposerSendFailure: fail,
    submitHarnessText: submit,
  });
  return null;
}

async function mount(tab: WorkspaceTab | null, live = true): Promise<void> {
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => { root.render(<Probe tab={tab} live={live} />); });
}
const say = async (payload: Partial<VoiceTranscriptPayload>): Promise<void> => {
  await act(async () => {
    mocks.listener?.({ messageId: 'm1', text: 'hello', createdAt: 1, ...payload });
    await Promise.resolve();
  });
};

beforeEach(() => { vi.clearAllMocks(); admit.mockResolvedValue({ sessionId: 'home-task', submit: async () => undefined }); admitToConversation.mockResolvedValue({ sessionId: 'lesson-owner', submit: async () => undefined }); });
afterEach(async () => { await act(async () => { root.unmount(); }); });

test('a spoken request is admitted from anywhere, even with no chat on screen', async () => {
  await mount(null);
  await say({ delegationId: 'd1', text: 'plan my week' });
  expect(mocks.runAdmitted).toHaveBeenCalledTimes(1);
  const { admit: run } = firstCall() as { admit: () => Promise<unknown> };
  await run();
  expect(admit).toHaveBeenCalledWith('plan my week');
  expect(ensure).not.toHaveBeenCalled();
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

test('a question picked on the lesson board is admitted as an ordinary request, nothing said about it', async () => {
  await mount(null);
  await act(async () => { mocks.ask?.({ text: 'What about a while loop?' }); await Promise.resolve(); });
  const { admit: run, report, teaching: passedTeaching } = firstCall() as {
    admit: () => Promise<unknown>;
    report: (kind: string, text: string) => void;
    teaching?: unknown;
  };
  await run();
  expect(admit).toHaveBeenCalledWith('What about a while loop?');
  expect(passedTeaching).toBe(teaching);
  expect(() => { report('progress', 'Working'); report('done', 'ok'); }).not.toThrow();
  expect(fail).not.toHaveBeenCalled();
});

test('a picked question that cannot start says why, instead of doing nothing', async () => {
  await mount(null);
  await act(async () => { mocks.ask?.({ text: 'What about a while loop?' }); await Promise.resolve(); });
  const { report } = firstCall() as { report: (kind: string, text: string) => void };
  report('failed', 'No coding agent is ready.');
  const update = fail.mock.calls[0]![0] as (current: unknown) => unknown;
  expect(update(null)).toEqual({ id: 1, message: 'No coding agent is ready.', text: 'What about a while loop?' });
  expect(update({ id: 4, message: 'old', text: 'old' })).toMatchObject({ id: 5 });
});

test('Open in Exec follows only the native lesson owner, never a last-admitted fallback', async () => {
  admit.mockResolvedValueOnce({ sessionId: 'conv-voice-1', submit: async () => undefined });
  await mount(null);
  await say({ delegationId: 'd1', text: 'explain recursion' });
  const { admit: run } = firstCall() as { admit: () => Promise<unknown> };
  await run();
  await act(async () => { mocks.open?.({}); await Promise.resolve(); });
  expect(openConversation).toHaveBeenCalledWith(null);
  await act(async () => { mocks.open?.({ conversationId: 'conv-explicit' }); await Promise.resolve(); });
  expect(openConversation).toHaveBeenCalledWith('conv-explicit');
});


test('a Stage follow-up stays in its lesson conversation after the voice destination changes', async () => {
  await mount(chat);
  await act(async () => { mocks.ask?.({ text: 'Why?', conversationId: 'lesson-owner' }); await Promise.resolve(); });
  const { admit: run } = firstCall() as { admit: () => Promise<unknown> };
  await run();
  expect(admitToConversation).toHaveBeenCalledWith('Why?', 'lesson-owner');
  expect(admit).not.toHaveBeenCalled();
});


test('the Stage is retired only after the Console reports a successful correlated open', async () => {
  await mount(chat);
  openConversation.mockResolvedValueOnce(false);
  await act(async () => { mocks.open?.({ conversationId: 'lesson-owner', handoffId: 10 }); await Promise.resolve(); });
  expect(mocks.complete).not.toHaveBeenCalled();
  openConversation.mockResolvedValueOnce(true);
  await act(async () => { mocks.open?.({ conversationId: 'lesson-owner', handoffId: 11 }); await Promise.resolve(); });
  expect(mocks.complete).toHaveBeenCalledExactlyOnceWith(11);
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
