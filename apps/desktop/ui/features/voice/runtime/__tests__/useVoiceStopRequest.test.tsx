import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessEventEnvelope } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { VoiceTranscriptPayload } from '../../../../platform/tauri/event-contract.js';
import type { TeachingPort } from '../teaching-hold.js';
import { useVoiceTranscriptDelivery, type VoiceTranscriptDelivery } from '../useVoiceTranscriptDelivery.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Event = HarnessEventEnvelope['event'];

const mocks = vi.hoisted(() => ({
  listener: null as null | ((payload: VoiceTranscriptPayload) => void),
  harnessListeners: [] as Array<(envelope: HarnessEventEnvelope) => void>,
  interrupt: vi.fn(async (_conversationId: string) => ({})),
  update: vi.fn(async (_id: string, _kind: string, _text: string) => undefined),
}));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: async (_name: string, listener: (payload: VoiceTranscriptPayload) => void) => {
    mocks.listener = listener;
    return () => { mocks.listener = null; };
  },
}));
vi.mock('../../../../platform/tauri/harness/events.js', () => ({
  onHarnessEvent: async (listener: (envelope: HarnessEventEnvelope) => void) => {
    mocks.harnessListeners.push(listener);
    return () => {
      mocks.harnessListeners = mocks.harnessListeners.filter((item) => item !== listener);
    };
  },
}));
vi.mock('../../../../platform/tauri/voice.js', () => ({ voiceDelegationUpdate: mocks.update }));
vi.mock('../../../../platform/tauri/harness/sessions.js', () => ({
  interruptHarnessSession: mocks.interrupt,
  steerHarnessSession: vi.fn(async () => ({ delivered: true })),
}));

const emitHarness = (sessionId: string, event: Event): void => {
  for (const listener of [...mocks.harnessListeners]) {
    listener({ sessionId, execTurnId: `turn-${sessionId}`, event } as HarnessEventEnvelope);
  }
};

const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

const admit = vi.fn();
let delivery: VoiceTranscriptDelivery | null = null;
let root: Root;

function Probe({ live, teaching }: { live: boolean; teaching?: TeachingPort }): null {
  delivery = useVoiceTranscriptDelivery({
    callLive: live,
    admit,
    composerOwnerTab: null,
    ensureHarnessSession: vi.fn(),
    ...(teaching ? { teaching } : {}),
    setComposerSendFailure: vi.fn(),
    submitHarnessText: vi.fn(),
  });
  return null;
}

const render = async (live = true, teaching?: TeachingPort): Promise<void> => {
  await act(async () => {
    root.render(<Probe live={live} {...(teaching ? { teaching } : {})} />);
    await flush();
  });
};

const ask = async (messageId: string, text: string, sessionId: string | null): Promise<void> => {
  admit.mockResolvedValueOnce(
    sessionId === null
      ? { kind: 'terminal', sessionId: null, message: 'Opened terminal.', submit: vi.fn(async () => undefined) }
      : { sessionId, submit: vi.fn(async () => undefined) },
  );
  await act(async () => {
    mocks.listener?.({ messageId, text, createdAt: 1, delegationId: `d-${messageId}` });
    await flush();
  });
};

const stop = async (): Promise<Record<string, unknown>> => {
  let output: Record<string, unknown> = {};
  await act(async () => { output = await delivery!.stopRequest(); });
  return output;
};

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.harnessListeners = [];
  root = createRoot(document.createElement('div'));
  await render();
});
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
  await act(async () => {
    emitHarness('conv-1', { kind: 'turn', status: 'completed', nativeTurnId: 'n1' } as Event);
    await flush();
  });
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

test('stopping by voice settles the delegation silently without reporting a failure', async () => {
  await ask('m1', 'run the tests', 'conv-1');
  mocks.interrupt.mockImplementationOnce(async (id: string) => {
    emitHarness(id, { kind: 'turn', status: 'interrupted', nativeTurnId: 'n1' } as Event);
    return {};
  });
  expect(await stop()).toEqual({ ok: true, stopped: 'run the tests', stillRunning: 0 });
  await act(async () => { await flush(); });
  expect(mocks.update.mock.calls.filter(([, kind]) => kind === 'failed')).toEqual([]);
  expect(mocks.update).toHaveBeenCalledWith('d-m1', 'done', '');
});

test('stop while a newer request is still admitting cancels that request without interrupting older running work', async () => {
  await ask('m1', 'check the release notes', 'conv-1');

  const admitGate = Promise.withResolvers<{ sessionId: string; submit: () => Promise<void> }>();
  const submitD2 = vi.fn(async () => undefined);
  admit.mockReturnValueOnce(admitGate.promise);
  await act(async () => {
    mocks.listener?.({ messageId: 'm2', text: 'run the tests', createdAt: 2, delegationId: 'd-m2' });
    await flush();
  });

  expect(await stop()).toEqual({ ok: true, stopped: 'run the tests', stillRunning: 1 });
  expect(mocks.interrupt).not.toHaveBeenCalled();

  await act(async () => {
    admitGate.resolve({ sessionId: 'conv-2', submit: submitD2 });
    await flush();
  });
  expect(submitD2).not.toHaveBeenCalled();
  expect(mocks.update.mock.calls.filter(([id, kind]) => id === 'd-m2' && kind === 'failed')).toEqual([]);
});

test('typed turns are never interrupted before submit succeeds, on conversation_busy, or during post-turn lesson playback', async () => {
  const submitGate = Promise.withResolvers<void>();
  admit.mockResolvedValueOnce({ sessionId: 'conv-busy', submit: () => submitGate.promise });
  await act(async () => {
    mocks.listener?.({ messageId: 'm1', text: 'check status', createdAt: 1, delegationId: 'd-m1' });
    await flush();
  });

  expect(await stop()).toEqual({ ok: true, stopped: 'check status', stillRunning: 0 });
  expect(mocks.interrupt).not.toHaveBeenCalled();
  await act(async () => {
    submitGate.reject({ code: 'conversation_busy', message: 'Busy.', retryable: false });
    await flush();
  });
  expect(mocks.interrupt).not.toHaveBeenCalled();

  const lessonGate = Promise.withResolvers<void>();
  const teaching: TeachingPort = {
    begin: async () => undefined,
    settled: () => lessonGate.promise,
    finish: async () => undefined,
  };
  await render(true, teaching);
  await ask('m2', 'explain auth', 'conv-2');
  await act(async () => {
    emitHarness('conv-2', { kind: 'message_completed', itemId: 'msg', text: 'Explained.' } as Event);
    emitHarness('conv-2', { kind: 'turn', status: 'completed', nativeTurnId: 'n2' } as Event);
    await flush();
  });

  expect(await stop()).toEqual({ ok: false, error: 'Nothing asked for on this call is still running.' });
  expect(mocks.interrupt).not.toHaveBeenCalled();
  lessonGate.resolve();
  await act(async () => { await flush(); });
});

test('a slow admission from an earlier call never enters the new call', async () => {
  const admitGate = Promise.withResolvers<{ sessionId: string; submit: () => Promise<void> }>();
  admit.mockReturnValueOnce(admitGate.promise);
  await act(async () => {
    mocks.listener?.({ messageId: 'm-old', text: 'old work', createdAt: 1, delegationId: 'd-old' });
    await flush();
  });

  await render(false);
  await render(true);

  await act(async () => {
    admitGate.resolve({ sessionId: 'conv-old', submit: async () => undefined });
    await flush();
  });
  expect(delivery!.openRequest()).toBe(false);
  expect(await stop()).toEqual({ ok: false, error: 'Nothing asked for on this call is still running.' });
  expect(mocks.interrupt).not.toHaveBeenCalled();
});
