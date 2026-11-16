/** While an agent works, the voice is told, now and then, what it is doing: never its answer, never twice. */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessEventEnvelope } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { NARRATION_TICK_MS, runDelegatedTurn } from '../delegated-turn.js';
import { FIRST_NOTE_MS, NOTE_GAP_MS } from '../../model/turn-digest.js';

const events = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock('../../../../platform/tauri/harness/events.js', () => ({ onHarnessEvent: events.listen }));

type Event = HarnessEventEnvelope['event'];
let emit: (event: Event) => void;
let reports: Array<[string, string]>;
const report = (kind: string, text: string): void => { reports.push([kind, text]); };
const statuses = (): string[] => reports.filter(([kind]) => kind === 'status').map(([, text]) => text);
const advance = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); };

const activity = (label: string, detail?: string): Event =>
  ({ kind: 'activity', itemId: `${label}${detail ?? ''}`, label, detail, status: 'started' }) as Event;
const delta = (itemId: string, text: string): Event => ({ kind: 'message_delta', itemId, text }) as Event;
const reply = (text: string): Event => ({ kind: 'message_completed', itemId: 'final', text }) as Event;
const turn = (status: string): Event => ({ kind: 'turn', status, nativeTurnId: 't' }) as Event;

beforeEach(() => {
  vi.useFakeTimers();
  reports = [];
  events.listen.mockReset();
  events.listen.mockImplementation(async (listener: (event: HarnessEventEnvelope) => void) => {
    emit = (event) => listener({ sessionId: 's1', event } as HarnessEventEnvelope);
    return vi.fn();
  });
});
afterEach(() => { vi.useRealTimers(); });

async function start(extra: Partial<Parameters<typeof runDelegatedTurn>[0]> = {}) {
  const done = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report, now: Date.now, ...extra });
  await advance(0);
  return done;
}

test('what the agent said it would do, and the step it is on, reach the voice as a status', async () => {
  const done = start();
  await advance(0);
  emit(delta('m1', "I'll check the failing auth tests."));
  emit(activity('Read', 'src/auth.test.ts'));
  await advance(FIRST_NOTE_MS + NARRATION_TICK_MS);
  expect(statuses()).toEqual(['The agent said: "I\'ll check the failing auth tests.". Latest step: Read auth.test.ts.']);
  emit(turn('completed'));
  await done;
});

// Wrong outcome: the answer is narrated while it is written, and then read again as the result.
test('the answer being written is never narrated, only the result speaks it', async () => {
  const done = start();
  await advance(0);
  emit(delta('final', 'The auth test times out because the mock token expires. Raise the TTL.'));
  await advance(10 * NOTE_GAP_MS);
  emit(reply('The auth test times out because the mock token expires. Raise the TTL.'));
  emit(turn('completed'));
  await done;
  expect(statuses()).toEqual([]);
  expect(reports.at(-1)).toEqual(['done', 'The auth test times out because the mock token expires. Raise the TTL.']);
});

// Wrong outcome: a status is said after the result, or keeps firing after the turn.
test('nothing is said once the turn is over', async () => {
  const done = start();
  await advance(0);
  emit(activity('Read', 'a.ts'));
  emit(turn('completed'));
  await done;
  await advance(10 * NOTE_GAP_MS);
  expect(statuses()).toEqual([]);
  expect(reports.map(([kind]) => kind)).toEqual(['progress', 'done']);
});

// Wrong outcome: the voice talks over a question the person has to answer.
test('nothing is narrated once the agent is waiting for the person', async () => {
  const done = start();
  await advance(0);
  emit({ kind: 'approval_request', nativeRequestId: 'r', title: 'Run it?', summary: '', options: [] } as unknown as Event);
  emit(activity('Read', 'a.ts'));
  await advance(10 * NOTE_GAP_MS);
  expect(statuses()).toEqual([]);
  emit(turn('completed'));
  await done;
});

// Wrong outcome: the voice narrates over the spoken lesson the agent is writing.
test('nothing is narrated once the agent has begun a lesson', async () => {
  const onLesson = vi.fn();
  const done = start({ onLesson });
  await advance(0);
  emit(delta('m1', '```exec-ui\n<lesson title="T">'));
  emit(activity('Read', 'a.ts'));
  await advance(10 * NOTE_GAP_MS);
  expect(statuses()).toEqual([]);
  emit(turn('completed'));
  await done;
});

test('a long run is spaced out, not narrated step by step', async () => {
  const done = start();
  await advance(0);
  for (let step = 0; step < 6; step += 1) {
    emit(activity(`Step ${step}`));
    await advance(NOTE_GAP_MS / 2);
  }
  expect(statuses().length).toBeLessThanOrEqual(4);
  emit(turn('completed'));
  await done;
});
