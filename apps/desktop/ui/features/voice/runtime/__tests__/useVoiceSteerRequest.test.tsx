import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessEventEnvelope } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { VoiceTranscriptPayload } from '../../../../platform/tauri/event-contract.js';
import { STILL_STARTING } from '../../model/voice-steer.js';
import type { TeachingPort } from '../teaching-hold.js';
import { useVoiceTranscriptDelivery, type VoiceTranscriptDelivery } from '../useVoiceTranscriptDelivery.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Event = HarnessEventEnvelope['event'];

const mocks = vi.hoisted(() => ({
  listener: null as null | ((payload: VoiceTranscriptPayload) => void),
  harnessListeners: [] as Array<(envelope: HarnessEventEnvelope) => void>,
  steer: vi.fn(async (_conversationId: string, _idea: string): Promise<{ delivered: boolean; reason?: string }> => ({ delivered: true })),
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
vi.mock('../../../../platform/tauri/voice.js', () => ({ voiceDelegationUpdate: vi.fn(async () => undefined) }));
vi.mock('../../../../platform/tauri/harness/sessions.js', () => ({
  interruptHarnessSession: vi.fn(async () => ({})),
  steerHarnessSession: mocks.steer,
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

const steer = async (idea: string): Promise<Record<string, unknown>> => {
  let output: Record<string, unknown> = {};
  await act(async () => { output = await delivery!.steerRequest(idea); });
  return output;
};

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.harnessListeners = [];
  root = createRoot(document.createElement('div'));
  await render();
});
afterEach(async () => { await act(async () => { root.unmount(); }); });

test('an idea goes to the newest spoken request still running', async () => {
  await ask('m1', 'check the release notes', 'conv-1');
  await ask('m2', 'run the tests', 'conv-2');
  expect(await steer('focus on login')).toMatchObject({ ok: true, passedTo: 'run the tests' });
  expect(mocks.steer).toHaveBeenCalledExactlyOnceWith('conv-2', 'focus on login');
});

test('finished work and an ended call have nothing to steer', async () => {
  await ask('m1', 'check the release notes', 'conv-1');
  await act(async () => {
    emitHarness('conv-1', { kind: 'turn', status: 'completed', nativeTurnId: 'n1' } as Event);
    await flush();
  });
  expect(await steer('focus on login')).toMatchObject({
    ok: false,
    error: expect.stringMatching(/Nothing asked for on this call is still running/),
  });
  await ask('m3', 'run the tests', 'conv-3');
  await render(false);
  expect(await steer('focus on login')).toMatchObject({ ok: false });
  expect(mocks.steer).not.toHaveBeenCalled();
});

test('a refusal from the agent is reported as not sent', async () => {
  await ask('m1', 'run the tests', 'conv-1');
  mocks.steer.mockResolvedValueOnce({ delivered: false, reason: 'unsupported' });
  expect(await steer('focus on login')).toMatchObject({ ok: false, error: expect.stringMatching(/cannot take new ideas/) });
});

test('a steer that fails is answered, not thrown, and the request stays steerable', async () => {
  await ask('m1', 'run the tests', 'conv-1');
  mocks.steer.mockRejectedValueOnce(new Error('engine busy'));
  expect(await steer('focus on login')).toEqual({ ok: false, error: "I couldn't pass that on. The chat can take it." });
  expect(await steer('focus on login')).toMatchObject({ ok: true });
});

test('steering a request sent to a terminal coding agent reports unsupported instead of nothing running', async () => {
  await ask('m1', 'check the release notes', 'conv-1');
  await ask('m2', 'list files', null);
  expect(await steer('include hidden files')).toMatchObject({
    ok: false,
    error: expect.stringMatching(/cannot take new ideas/),
  });
  expect(mocks.steer).not.toHaveBeenCalled();
});

test('steering while a newer request is still admitting never injects the idea into an older running task', async () => {
  await ask('m1', 'check the release notes', 'conv-1');

  const admitGate = Promise.withResolvers<{ sessionId: string; submit: () => Promise<void> }>();
  admit.mockReturnValueOnce(admitGate.promise);
  await act(async () => {
    mocks.listener?.({ messageId: 'm2', text: 'run the tests', createdAt: 2, delegationId: 'd-m2' });
    await flush();
  });

  expect(await steer('use postgres')).toEqual({ ok: false, error: STILL_STARTING });
  expect(mocks.steer).not.toHaveBeenCalled();

  admitGate.resolve({ sessionId: 'conv-2', submit: async () => undefined });
  await act(async () => { await flush(); });
});

test('typed turns are never steered before submit succeeds, on conversation_busy, or during post-turn lesson playback', async () => {
  const submitGate = Promise.withResolvers<void>();
  admit.mockResolvedValueOnce({ sessionId: 'conv-busy', submit: () => submitGate.promise });
  await act(async () => {
    mocks.listener?.({ messageId: 'm1', text: 'check status', createdAt: 1, delegationId: 'd-m1' });
    await flush();
  });

  expect(await steer('add logging')).toMatchObject({ ok: false });
  expect(mocks.steer).not.toHaveBeenCalled();
  await act(async () => {
    submitGate.reject({ code: 'conversation_busy', message: 'Busy.', retryable: false });
    await flush();
  });
  expect(await steer('add logging')).toMatchObject({ ok: false });
  expect(mocks.steer).not.toHaveBeenCalled();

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

  expect(await steer('add logging')).toMatchObject({
    ok: false,
    error: expect.stringMatching(/Nothing asked for on this call is still running/),
  });
  expect(mocks.steer).not.toHaveBeenCalled();
  lessonGate.resolve();
  await act(async () => { await flush(); });
});

test('a slow admission from an earlier call cannot be steered by a new call', async () => {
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
  expect(await steer('add logging')).toMatchObject({
    ok: false,
    error: expect.stringMatching(/Nothing asked for on this call is still running/),
  });
  expect(mocks.steer).not.toHaveBeenCalled();
});
