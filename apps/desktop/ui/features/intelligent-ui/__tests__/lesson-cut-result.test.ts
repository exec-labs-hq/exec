/**
 * A lesson the person cut short does not come back as a spoken summary.
 *
 * Reproduced against the real Gemini Live service: the person spoke over a lesson (scene 3 of 5) to ask
 * something else. The lesson stopped, and the held result of the lesson's request was then released and
 * spoken ("So animals don't photosynthesize...") as the reply to the new question.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';

import type { HarnessEventEnvelope } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { runAdmittedTurn } from '../../voice/runtime/voice-admission.js';
import { LessonVoice } from '../runtime/lesson-voice.js';

const events = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock('../../../platform/tauri/harness/events.js', () => ({ onHarnessEvent: events.listen }));

type Event = HarnessEventEnvelope['event'];
const flush = async (): Promise<void> => {
  for (let i = 0; i < 16; i += 1) await Promise.resolve();
};
const LESSON = 'Intro.\n\n```exec-ui\n<lesson title="L"><scene say="One."><text>a</text></scene><scene say="Two."><text>b</text></scene></lesson>\n```\n\nSo that is the summary.';

describe('a lesson cut short by the person', () => {
  let listeners: Array<(envelope: HarnessEventEnvelope) => void>;
  beforeEach(() => {
    listeners = [];
    events.listen.mockReset();
    events.listen.mockImplementation(async (listener: (envelope: HarnessEventEnvelope) => void) => {
      listeners.push(listener);
      return () => { listeners = listeners.filter((entry) => entry !== listener); };
    });
  });
  const emit = (execTurnId: string, event: Event): void => {
    for (const listener of [...listeners]) listener({ sessionId: 'c1', execTurnId, event } as HarnessEventEnvelope);
  };

  /** A spoken request whose reply is a two-scene lesson; the agent has finished and the lesson is being spoken. */
  async function lessonInProgress(voice: LessonVoice, turn: string, reports: Array<[string, string]>) {
    const teaching = {
      begin: (id: string, requestId: string) => voice.begin(id, requestId),
      allowTurn: (id: string, requestId: string, turnId: string) => voice.allowTurn(id, requestId, turnId),
      closeTurn: (id: string, turnId: string) => voice.closeTurn(id, turnId),
      settled: (id: string) => voice.settled(id),
      cutShort: (requestId: string) => voice.cutShort(requestId),
      finish: (id: string, requestId: string) => voice.finish(id, requestId),
    };
    const done = runAdmittedTurn({
      admit: async () => ({ sessionId: 'c1', submit: async () => { emit(turn, { kind: 'turn', status: 'started', nativeTurnId: turn } as Event); } }),
      report: (kind, text) => { reports.push([kind, text]); },
      teaching,
      onLesson: async () => { voice.conductorFor(`${turn}:m1#0/0`, 'c1')?.update(['One.', 'Two.'], true); },
    });
    await flush();
    emit(turn, { kind: 'message_delta', itemId: 'm1', text: LESSON } as Event);
    emit(turn, { kind: 'message_completed', itemId: 'm1', text: LESSON } as Event);
    emit(turn, { kind: 'turn', status: 'completed', nativeTurnId: turn } as Event);
    await flush();
    return { done };
  }

  test('speaking over the lesson ends the request quietly: its summary is not said after the new question', async () => {
    const voice = new LessonVoice();
    voice.attach({ narrate: vi.fn(async () => undefined), interrupt: vi.fn() });
    const reports: Array<[string, string]> = [];
    const { done: turn } = await lessonInProgress(voice, 'turn-1', reports);

    voice.hear('turn-1:m1#0/0:0', 'started');
    await flush();
    voice.hear('turn-1:m1#0/0:0', 'interrupted'); // the person spoke over scene 1
    await turn;

    expect(reports).toEqual([['done', '']]);
  });

  test('a lesson heard through still has its summary said', async () => {
    const voice = new LessonVoice();
    voice.attach({ narrate: vi.fn(async () => undefined), interrupt: vi.fn() });
    const reports: Array<[string, string]> = [];
    const { done: turn } = await lessonInProgress(voice, 'turn-1', reports);

    for (const line of ['turn-1:m1#0/0:0', 'turn-1:m1#0/0:1']) {
      voice.hear(line, 'started');
      await flush();
      voice.hear(line, 'ended');
      await flush();
    }
    await turn;

    expect(reports).toEqual([['done', 'Intro.\n\nSo that is the summary.']]);
  });

  test('the Stop button and Escape are the same: nothing is said afterwards', async () => {
    const voice = new LessonVoice();
    voice.attach({ narrate: vi.fn(async () => undefined), interrupt: vi.fn() });
    const reports: Array<[string, string]> = [];
    const { done: turn } = await lessonInProgress(voice, 'turn-1', reports);

    voice.hear('turn-1:m1#0/0:0', 'started');
    await flush();
    voice.stopAll();
    await turn;

    expect(reports).toEqual([['done', '']]);
  });

  test('another request is told as usual while the first one stays quiet', async () => {
    const voice = new LessonVoice();
    voice.attach({ narrate: vi.fn(async () => undefined), interrupt: vi.fn() });
    const first: Array<[string, string]> = [];
    const { done: turn } = await lessonInProgress(voice, 'turn-1', first);
    voice.hear('turn-1:m1#0/0:0', 'started');
    await flush();

    const second: Array<[string, string]> = [];
    const answer = runAdmittedTurn({
      admit: async () => ({ sessionId: 'c1', submit: async () => { emit('turn-2', { kind: 'turn', status: 'started', nativeTurnId: 'n2' } as Event); } }),
      report: (kind, text) => { second.push([kind, text]); },
      teaching: {
        begin: (id, requestId) => voice.begin(id, requestId),
        allowTurn: (id, requestId, turnId) => voice.allowTurn(id, requestId, turnId),
        closeTurn: (id, turnId) => voice.closeTurn(id, turnId),
        settled: (id) => voice.settled(id),
        cutShort: (requestId) => voice.cutShort(requestId),
        finish: (id, requestId) => voice.finish(id, requestId),
      },
    });
    await flush();
    voice.hear('turn-1:m1#0/0:0', 'interrupted');
    emit('turn-2', { kind: 'message_completed', itemId: 'm2', text: 'Hydrogen.' } as Event);
    emit('turn-2', { kind: 'turn', status: 'completed', nativeTurnId: 'n2' } as Event);
    await Promise.all([turn, answer]);

    expect(first).toEqual([['done', '']]);
    expect(second).toEqual([['done', 'Hydrogen.']]);
  });
});
