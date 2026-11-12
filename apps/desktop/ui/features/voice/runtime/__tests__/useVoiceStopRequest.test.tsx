import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { VoiceTranscriptPayload } from '../../../../platform/tauri/event-contract.js';
import { useVoiceTranscriptDelivery, type VoiceTranscriptDelivery } from '../useVoiceTranscriptDelivery.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  listener: null as null | ((payload: VoiceTranscriptPayload) => void),
  interrupt: vi.fn(async (_conversationId: string) => ({})),
  finish: new Map<string, () => void>(),
}));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: async (_name: string, listener: (payload: VoiceTranscriptPayload) => void) => {
    mocks.listener = listener;
    return () => { mocks.listener = null; };
  },
}));
vi.mock('../../../../platform/tauri/voice.js', () => ({ voiceDelegationUpdate: vi.fn(async () => undefined) }));
vi.mock('../../../../platform/tauri/harness/sessions.js', () => ({ interruptHarnessSession: mocks.interrupt }));
// A turn runs until the test finishes it, as a real agent turn runs until it ends.
vi.mock('../voice-admission.js', () => ({
  runAdmittedTurn: async ({ admit }: { admit: () => Promise<{ sessionId: string | null }> }) => {
    const { sessionId } = await admit();
    await new Promise<void>((resolve) => { mocks.finish.set(sessionId ?? 'terminal', resolve); });
  },
}));

const admit = vi.fn();
let delivery: VoiceTranscriptDelivery | null = null;
let root: ReturnType<typeof createRoot>;

function Probe({ live }: { live: boolean }): null {
  delivery = useVoiceTranscriptDelivery({
    callLive: live, admit, composerOwnerTab: null, ensureHarnessSession: vi.fn(),
    setComposerSendFailure: vi.fn(), submitHarnessText: vi.fn(),
  });
  return null;
}
const render = async (live = true): Promise<void> => { await act(async () => { root.render(<Probe live={live} />); }); };
const ask = async (messageId: string, text: string, sessionId: string | null): Promise<void> => {
  admit.mockResolvedValueOnce(sessionId === null ? { kind: 'terminal', sessionId: null, message: '', submit: vi.fn() } : { sessionId, submit: vi.fn() });
  await act(async () => {
    mocks.listener?.({ messageId, text, createdAt: 1, delegationId: `d-${messageId}` });
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
};
const stop = async (): Promise<Record<string, unknown>> => {
  let output: Record<string, unknown> = {};
  await act(async () => { output = await delivery!.stopRequest(); });
  return output;
};

beforeEach(async () => { vi.clearAllMocks(); mocks.finish.clear(); root = createRoot(document.createElement('div')); await render(); });
afterEach(async () => { await act(async () => { root.unmount(); }); });

test('stop interrupts the newest spoken request still running, then the one before it', async () => {
  await ask('m1', 'check the release notes', 'conv-1');
  await ask('m2', 'run the tests', 'conv-2');
  expect(await stop()).toEqual({ ok: true, stopped: 'run the tests', stillRunning: 1 });
  expect(mocks.interrupt).toHaveBeenLastCalledWith('conv-2');
  expect(await stop()).toEqual({ ok: true, stopped: 'check the release notes', stillRunning: 0 });
  expect(mocks.interrupt).toHaveBeenLastCalledWith('conv-1');
});

test('finished work, terminal requests and an ended call leave nothing to stop', async () => {
  await ask('m1', 'check the release notes', 'conv-1');
  await act(async () => { mocks.finish.get('conv-1')!(); });
  await ask('m2', 'list files', null);
  expect(await stop()).toEqual({ ok: false, error: 'Nothing asked for on this call is still running.' });
  await ask('m3', 'run the tests', 'conv-3');
  await render(false);
  expect(await stop()).toMatchObject({ ok: false });
  expect(mocks.interrupt).not.toHaveBeenCalled();
});

test('a stop that fails keeps the request, so it can be tried again', async () => {
  await ask('m1', 'run the tests', 'conv-1');
  mocks.interrupt.mockRejectedValueOnce(new Error('engine busy'));
  expect(await stop()).toEqual({ ok: false, error: "I couldn't stop it. The stop button in the chat can." });
  expect(await stop()).toMatchObject({ ok: true, stopped: 'run the tests' });
});

test('opening the latest request says whether there was one', async () => {
  expect(delivery!.openRequest()).toBe(false);
  await ask('m1', 'run the tests', 'conv-1');
  expect(delivery!.openRequest()).toBe(true);
});
