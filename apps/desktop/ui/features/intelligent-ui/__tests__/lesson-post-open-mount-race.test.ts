import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { HarnessEventEnvelope } from '../../../../../../packages/core/src/harness-host/protocol.js';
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

describe('post-open IPC hydration and passive-effect mount race', () => {
  let listeners: Array<(envelope: HarnessEventEnvelope) => void>;

  beforeEach(() => {
    listeners = [];
    events.listen.mockImplementation(async (listener: (envelope: HarnessEventEnvelope) => void) => {
      listeners.push(listener);
      return () => { listeners = listeners.filter((candidate) => candidate !== listener); };
    });
  });

  const emit = (execTurnId: string, event: Event, sessionId = 'c1'): void => {
    for (const listener of [...listeners]) {
      listener({ sessionId, execTurnId, event } as HarnessEventEnvelope);
    }
  };

  test('narrates all scenes when turn completes before post-navigation item load mounts Lesson', async () => {
    const voice = new LessonVoice();
    const attached = ports();
    voice.attach(attached);
    const reports: Array<[string, string]> = [];
    let mounted: LessonConductor | null = null;

    const teaching = {
      begin: (id: string, req: string) => voice.begin(id, req),
      allowTurn: (id: string, req: string, turnId: string) => voice.allowTurn(id, req, turnId),
      expectLesson: (id: string, req: string) => voice.expectLesson(id, req, 200),
      closeTurn: (id: string, turnId: string) => voice.closeTurn(id, turnId),
      settled: (id: string) => voice.settled(id),
      finish: (id: string, req: string) => voice.finish(id, req),
    };

    const reply = 'Intro.\n\n```exec-ui\n<lesson title="Lightning"><scene say="Scene one."><text>1</text></scene><scene say="Scene two."><text>2</text></scene></lesson>\n```';
    const hydrateGate = Promise.withResolvers<void>();

    const turnPromise = runAdmittedTurn({
      admit: async () => ({
        sessionId: 'c1',
        submit: async () => {
          emit('turn-live', { kind: 'turn', status: 'started', nativeTurnId: 'n1' } as Event);
        },
      }),
      report: (kind, text) => { reports.push([kind, text]); },
      teaching,
      // Real app: onOpenConversation resolves once route state is set, BEFORE PersonalTaskChat finishes loadInitial IPC.
      onLesson: async () => {
        void hydrateGate.promise.then(async () => {
          // React render phase calls conductorFor; passive useEffect calls update() a microtask later.
          mounted = voice.conductorFor('turn-live:m1#0/0', 'c1');
          await Promise.resolve();
          mounted?.update(['Scene one.', 'Scene two.'], true);
        });
      },
    });
    await flush();

    emit('turn-live', { kind: 'message_delta', itemId: 'm1', text: reply } as Event);
    emit('turn-live', { kind: 'message_completed', itemId: 'm1', text: reply } as Event);
    emit('turn-live', { kind: 'turn', status: 'completed', nativeTurnId: 'n1' } as Event);
    await flush();

    // Must still be waiting for PersonalTaskChat item hydration + Lesson mount!
    expect(reports).toEqual([]);

    hydrateGate.resolve();
    await flush();

    expect(mounted).not.toBeNull();
    expect(attached.narrate).toHaveBeenCalledWith('turn-live:m1#0/0:0', 'Scene one.');
    expect(reports).toEqual([]);

    voice.hear('turn-live:m1#0/0:0', 'started');
    await flush();
    expect(voice.getProgress()).toEqual({ step: 1, total: 2 });
    voice.hear('turn-live:m1#0/0:0', 'ended');
    await flush();
    voice.hear('turn-live:m1#0/0:1', 'started');
    await flush();
    expect(voice.getProgress()).toEqual({ step: 2, total: 2 });
    voice.hear('turn-live:m1#0/0:1', 'ended');

    await turnPromise;
    expect(reports).toEqual([['done', 'Intro.']]);
  });

  test('settles cleanly after mountWaitMs when a lesson block has zero valid scenes and never mounts', async () => {
    const voice = new LessonVoice();
    voice.attach(ports());
    const reports: Array<[string, string]> = [];
    const teaching = {
      begin: (id: string, req: string) => voice.begin(id, req),
      allowTurn: (id: string, req: string, turnId: string) => voice.allowTurn(id, req, turnId),
      expectLesson: (id: string, req: string) => voice.expectLesson(id, req, 20),
      closeTurn: (id: string, turnId: string) => voice.closeTurn(id, turnId),
      settled: (id: string) => voice.settled(id),
      finish: (id: string, req: string) => voice.finish(id, req),
    };
    const emptyLesson = '```exec-ui\n<lesson title="Empty"></lesson>\n```';
    const turnPromise = runAdmittedTurn({
      admit: async () => ({
        sessionId: 'c1',
        submit: async () => { emit('turn-empty', { kind: 'turn', status: 'started', nativeTurnId: 'ne' } as Event); },
      }),
      report: (kind, text) => { reports.push([kind, text]); },
      teaching,
      onLesson: async () => undefined,
    });
    await flush();
    emit('turn-empty', { kind: 'message_delta', itemId: 'm2', text: emptyLesson } as Event);
    emit('turn-empty', { kind: 'message_completed', itemId: 'm2', text: emptyLesson } as Event);
    emit('turn-empty', { kind: 'turn', status: 'completed', nativeTurnId: 'ne' } as Event);
    await turnPromise;
    expect(reports).toHaveLength(1);
    expect(reports[0]?.[0]).toBe('done');
  });
});
