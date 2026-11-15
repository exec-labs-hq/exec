import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { HarnessEventEnvelope } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessLedgerItem } from '../../../entities/harness/model/ledger.js';
import { assistantMessageKey, liveTailMessageKey, turnIdOfMessageKey } from '../../conversations/transcript/public.js';
import { runAdmittedTurn } from '../../voice/runtime/voice-admission.js';
import type { LessonConductor } from '../runtime/lesson-conductor.js';
import { LessonVoice } from '../runtime/lesson-voice.js';

const events = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock('../../../platform/tauri/harness/events.js', () => ({ onHarnessEvent: events.listen }));

type Event = HarnessEventEnvelope['event'];
const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
};
const ports = () => ({ narrate: vi.fn(async (_id: string, _text: string) => undefined), interrupt: vi.fn() });

function teachingFor(voice: LessonVoice, calls: string[] = []) {
  return {
    begin: async (conversationId: string, requestId: string) => {
      calls.push(`begin:${requestId}`);
      await voice.begin(conversationId, requestId);
    },
    allowTurn: (conversationId: string, requestId: string, turnId: string) => {
      calls.push(`allow:${requestId}:${turnId}`);
      voice.allowTurn(conversationId, requestId, turnId);
    },
    closeTurn: (conversationId: string, turnId: string) => {
      calls.push(`closeTurn:${turnId}`);
      voice.closeTurn(conversationId, turnId);
    },
    settled: (conversationId: string) => voice.settled(conversationId),
    finish: async (conversationId: string, requestId: string) => {
      calls.push(`finish:${requestId}`);
      await voice.finish(conversationId, requestId);
    },
  };
}

describe('A1 (F-01): lesson narration turn eligibility', () => {
  let listeners: Array<(envelope: HarnessEventEnvelope) => void>;

  beforeEach(() => {
    listeners = [];
    events.listen.mockReset();
    events.listen.mockImplementation(async (listener: (envelope: HarnessEventEnvelope) => void) => {
      listeners.push(listener);
      return () => {
        listeners = listeners.filter((entry) => entry !== listener);
      };
    });
  });

  const emit = (execTurnId: string, event: Event, sessionId = 'c1'): void => {
    for (const listener of [...listeners]) {
      listener({ sessionId, execTurnId, event } as HarnessEventEnvelope);
    }
  };

  test('turnIdOfMessageKey agrees with liveTailMessageKey, assistantMessageKey, and block/lesson suffixes', () => {
    const tailKey = liveTailMessageKey({ execTurnId: 'turn-uuid-1', itemId: 'msg-1' });
    const item = {
      id: 'canonical:abc:def',
      sequence: 2,
      source: 'harness',
      kind: 'assistant_message',
      turnId: 'turn-uuid-1',
      parentItemId: null,
      textContent: 'hi',
      payloadJson: JSON.stringify({ kind: 'item_upsert', itemId: 'msg-1' }),
      contentSha256: null,
      createdAt: 1,
      contentBlocks: [],
      contentBlocksTruncated: false,
    } satisfies HarnessLedgerItem;
    const settledKey = assistantMessageKey(item);
    expect(settledKey).toBe(tailKey);
    expect(turnIdOfMessageKey(tailKey)).toBe('turn-uuid-1');
    expect(turnIdOfMessageKey(`${settledKey}#0/0`)).toBe('turn-uuid-1');
    expect(turnIdOfMessageKey(null)).toBeNull();
    expect(turnIdOfMessageKey('no-separator')).toBeNull();
  });

  test('an old lesson mounted late stays silent while the spoken turn lesson is narrated', async () => {
    const voice = new LessonVoice();
    voice.attach(ports());
    await voice.begin('c1', 'req-1');
    voice.allowTurn('c1', 'req-1', 'turn-live');

    expect(voice.conductorFor('turn-old:msg-0#0/0', 'c1')).toBeNull();
    expect(voice.conductorFor('turn-live:msg-1#0/0', 'c1')).not.toBeNull();
  });

  test('a refused busy repeat never revokes the active spoken turn or registers a turn, and finish runs once per request', async () => {
    const voice = new LessonVoice();
    voice.attach(ports());
    const calls: string[] = [];
    const teaching = teachingFor(voice, calls);
    const reports1: Array<[string, string]> = [];
    const reports2: Array<[string, string]> = [];

    const firstTurn = runAdmittedTurn({
      admit: async () => ({
        sessionId: 'c1',
        submit: async () => {
          emit('turn-1', { kind: 'turn', status: 'started', nativeTurnId: 'native-1' } as Event);
        },
      }),
      report: (kind, text) => { reports1.push([kind, text]); },
      teaching,
    });
    await flush();

    // Second request arrives while turn-1 is running and is refused with conversation_busy.
    await runAdmittedTurn({
      admit: async () => ({
        sessionId: 'c1',
        submit: async () => {
          emit('turn-stale', { kind: 'message_delta', itemId: 'm0', text: 'stale' } as Event);
          throw { code: 'conversation_busy', message: 'busy', retryable: true };
        },
      }),
      report: (kind, text) => { reports2.push([kind, text]); },
      teaching,
    });

    expect(reports2).toHaveLength(1);
    expect(reports2[0]![0]).toBe('done');

    // Console opens late and mounts both an older lesson and turn-1's new lesson AFTER the busy repeat finished.
    expect(voice.conductorFor('turn-old:msg-0#0/0', 'c1')).toBeNull();
    const activeConductor = voice.conductorFor('turn-1:msg-1#0/0', 'c1');
    expect(activeConductor).not.toBeNull();

    emit('turn-1', { kind: 'message_completed', itemId: 'm1', text: 'Done.' } as Event);
    emit('turn-1', { kind: 'turn', status: 'completed', nativeTurnId: 'native-1' } as Event);
    await firstTurn;

    expect(reports1).toEqual([['done', 'Done.']]);
    const finishCalls = calls.filter((entry) => entry.startsWith('finish:'));
    expect(finishCalls).toHaveLength(2);
    expect(new Set(finishCalls).size).toBe(2);
  });

  test('overlapping requests isolate eligibility, preserve live-to-settled and tab-switch remounts, and drop failed submits', async () => {
    const voice = new LessonVoice();
    voice.attach(ports());
    const teaching = teachingFor(voice);

    // Failed submit drops buffered turn:started registration.
    await runAdmittedTurn({
      admit: async () => ({
        sessionId: 'c1',
        submit: async () => {
          emit('turn-aborted', { kind: 'turn', status: 'started', nativeTurnId: 'n0' } as Event);
          throw new Error('network failed');
        },
      }),
      report: () => undefined,
      teaching,
    });
    expect(voice.conductorFor('turn-aborted:msg#0/0', 'c1')).toBeNull();

    // Two overlapping requests: ending req-a keeps req-b's turn-b eligible, while turn-a's unmounted conductor winds up cleanly.
    await voice.begin('c1', 'req-a');
    voice.allowTurn('c1', 'req-a', 'turn-a');
    const conductorA = voice.conductorFor('turn-a:msg-a#0/0', 'c1')!;
    expect(conductorA).not.toBeNull();
    conductorA.update(['Scene one.'], false);
    await flush();

    await voice.begin('c1', 'req-b');
    voice.allowTurn('c1', 'req-b', 'turn-b');

    // Simulate turn-a ending while unmounted (closed was still false): closeTurn lets settled() finish once line ends.
    voice.closeTurn('c1', 'turn-a');
    voice.hear('turn-a:msg-a#0/0:0', 'started');
    await flush();
    voice.hear('turn-a:msg-a#0/0:0', 'ended');
    await voice.finish('c1', 'req-a');

    // Live-to-settled & tab-switch remount of turn-a keeps its existing conductor, while turn-b remains eligible.
    expect(voice.conductorFor('turn-a:msg-a#0/0', 'c1')).toBe(conductorA);
    expect(voice.conductorFor('turn-a:msg-a-other#0/0', 'c1')).toBeNull();
    expect(voice.conductorFor('turn-b:msg-b#0/0', 'c1')).not.toBeNull();
  });

  test('awaits bounded conversation open on onLesson before settling reports or revoking turn eligibility (B1.1)', async () => {
    const voice = new LessonVoice();
    const attached = ports();
    voice.attach(attached);
    const teaching = teachingFor(voice);
    const reports: Array<[string, string]> = [];
    const openGate = Promise.withResolvers<void>();
    let mountedConductor: LessonConductor | null = null;

    const turnPromise = runAdmittedTurn({
      admit: async () => ({
        sessionId: 'c1',
        submit: async () => {
          emit('turn-fast', { kind: 'turn', status: 'started', nativeTurnId: 'nf' } as Event);
        },
      }),
      report: (kind, text) => { reports.push([kind, text]); },
      teaching,
      onLesson: async () => {
        await openGate.promise;
        mountedConductor = voice.conductorFor('turn-fast:m1#0/0', 'c1');
        mountedConductor?.update(['Fast lesson scene.'], true);
      },
    });
    await flush();

    const lessonReply = 'Intro.\n\n```exec-ui\n<lesson title="Fast"><scene say="Fast lesson scene."><text>Body</text></scene></lesson>\n```';
    emit('turn-fast', { kind: 'message_delta', itemId: 'm1', text: lessonReply } as Event);
    emit('turn-fast', { kind: 'message_completed', itemId: 'm1', text: lessonReply } as Event);
    emit('turn-fast', { kind: 'turn', status: 'completed', nativeTurnId: 'nf' } as Event);
    await flush();

    // Turn completed while Console is still opening: report must wait for open + lesson narration.
    expect(reports).toEqual([]);
    openGate.resolve();
    await flush();

    expect(mountedConductor).not.toBeNull();
    expect(reports).toEqual([]);

    voice.hear('turn-fast:m1#0/0:0', 'started');
    await flush();
    voice.hear('turn-fast:m1#0/0:0', 'ended');
    await turnPromise;
    expect(reports).toEqual([['done', 'Intro.']]);

    // A stalled onLesson gives up after openWaitMs rather than hanging the request.
    const stalledReports: Array<[string, string]> = [];
    const stalledTurn = runAdmittedTurn({
      admit: async () => ({
        sessionId: 'c1',
        submit: async () => {
          emit('turn-stalled', { kind: 'turn', status: 'started', nativeTurnId: 'ns' } as Event);
        },
      }),
      report: (kind, text) => { stalledReports.push([kind, text]); },
      teaching,
      onLesson: () => new Promise<void>(() => undefined),
      openWaitMs: 15,
    });
    await flush();
    emit('turn-stalled', { kind: 'message_delta', itemId: 'm2', text: lessonReply } as Event);
    emit('turn-stalled', { kind: 'message_completed', itemId: 'm2', text: lessonReply } as Event);
    emit('turn-stalled', { kind: 'turn', status: 'completed', nativeTurnId: 'ns' } as Event);
    await stalledTurn;
    expect(stalledReports).toEqual([['done', 'Intro.']]);
  });
});
