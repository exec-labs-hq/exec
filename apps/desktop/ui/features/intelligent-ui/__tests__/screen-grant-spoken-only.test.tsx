import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { HarnessEventEnvelope } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { VoiceTranscriptPayload } from '../../../platform/tauri/event-contract.js';
import { useVoiceTranscriptDelivery } from '../../voice/runtime/useVoiceTranscriptDelivery.js';
import { useLessonVoice } from '../runtime/useLessonVoice.js';

const ipc = vi.hoisted(() => ({
  screenGrantBegin: vi.fn(async () => undefined),
  screenGrantEnd: vi.fn(async () => undefined),
  narrateLine: vi.fn(async () => undefined),
  stopSpeaking: vi.fn(async () => undefined),
  reportDelegationUpdate: vi.fn(async () => undefined),
  listeners: new Map<string, (payload: unknown) => void>(),
  harnessListeners: [] as Array<(envelope: HarnessEventEnvelope) => void>,
}));

vi.mock('../../../platform/tauri/screen-grant.js', () => ({
  screenGrantBegin: ipc.screenGrantBegin,
  screenGrantEnd: ipc.screenGrantEnd,
}));
vi.mock('../../../platform/tauri/voice.js', () => ({
  narrateLine: ipc.narrateLine,
  stopSpeaking: ipc.stopSpeaking,
  reportDelegationUpdate: ipc.reportDelegationUpdate,
}));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (event: string, handler: (payload: unknown) => void) => {
    ipc.listeners.set(event, handler);
    return () => { ipc.listeners.delete(event); };
  }),
}));
vi.mock('../../../platform/tauri/harness/events.js', () => ({
  onHarnessEvent: vi.fn(async (handler: (envelope: HarnessEventEnvelope) => void) => {
    ipc.harnessListeners.push(handler);
    return () => {
      ipc.harnessListeners = ipc.harnessListeners.filter((item) => item !== handler);
    };
  }),
}));
vi.mock('../../../platform/tauri/harness/sessions.js', () => ({
  interruptHarnessSession: vi.fn(async () => undefined),
}));

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

describe('A2 (F-04): screen_read leases open only on spoken requests and revoke on call end', () => {
  let host: HTMLDivElement;
  let root: Root;
  const submitHarnessText = vi.fn(async (..._args: unknown[]) => undefined);

  function Harness({ callLive }: { callLive: boolean }) {
    const lesson = useLessonVoice(callLive);
    useVoiceTranscriptDelivery({
      callLive,
      admit: async () => ({
        sessionId: 'conv-1',
        submit: async () => {
          for (const listener of [...ipc.harnessListeners]) {
            listener({
              sessionId: 'conv-1',
              execTurnId: 'turn-1',
              event: { kind: 'turn', status: 'started', nativeTurnId: 'n1' },
            } as HarnessEventEnvelope);
          }
        },
      }),
      composerOwnerTab: {
        id: 'tab-1',
        kind: 'chat',
        title: 'Chat',
        threadId: 'thread-1',
        conversationId: 'conv-1',
        harnessId: 'pi',
        modelId: null,
      } as never,
      ensureHarnessSession: async () => ({ binding: { sessionId: 'conv-1' } }),
      teaching: lesson.teaching,
      setComposerSendFailure: () => undefined,
      submitHarnessText,
    });
    return null;
  }

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    ipc.screenGrantBegin.mockClear();
    ipc.screenGrantEnd.mockClear();
    submitHarnessText.mockClear();
    ipc.listeners.clear();
    ipc.harnessListeners = [];
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  test('typed sends and plain dictation never open a lease; spoken requests pass a lease_id and call end revokes open leases', async () => {
    await act(async () => {
      root.render(createElement(Harness, { callLive: true }));
      await flush();
    });

    // 1. Typed composer submission: never invokes screenGrantBegin.
    await submitHarnessText('Explain this screen', [], 'Explain this screen', { binding: { sessionId: 'conv-1' } });
    expect(ipc.screenGrantBegin).not.toHaveBeenCalled();

    // 2. Plain dictation transcript (no delegationId): types into chat, never invokes screenGrantBegin.
    const onTranscript = ipc.listeners.get('voice:transcript') as ((payload: VoiceTranscriptPayload) => void) | undefined;
    expect(onTranscript).toBeTypeOf('function');
    await act(async () => {
      onTranscript?.({ messageId: 'm-dictation', text: 'Dictated message', createdAt: 1 });
      await flush();
    });
    expect(submitHarnessText).toHaveBeenCalledTimes(2);
    expect(ipc.screenGrantBegin).not.toHaveBeenCalled();

    // 3. Spoken live request (carries delegationId): opens a lease with (conversationId, leaseId).
    await act(async () => {
      onTranscript?.({ messageId: 'm-spoken', text: 'What is on my screen?', delegationId: 'del-1', createdAt: 2 });
      await flush();
    });
    expect(ipc.screenGrantBegin).toHaveBeenCalledTimes(1);
    const [convId, leaseId] = ipc.screenGrantBegin.mock.calls[0]! as unknown as [string, string];
    expect(convId).toBe('conv-1');
    expect(typeof leaseId).toBe('string');
    expect(leaseId.length).toBeGreaterThan(0);

    // 4. Call drops while turn is still in flight -> open lease is immediately ended.
    await act(async () => {
      root.render(createElement(Harness, { callLive: false }));
      await flush();
    });
    expect(ipc.screenGrantEnd).toHaveBeenCalledWith('conv-1', leaseId);
  });
});
