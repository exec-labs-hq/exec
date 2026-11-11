import { beforeEach, expect, test, vi } from 'vitest';
import type { HarnessEventEnvelope } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { BUSY_SENTENCE, KEEPALIVE_MS, runDelegatedTurn, TOO_LONG } from '../delegated-turn.js';
import { runAdmittedTurn } from '../voice-admission.js';

const events = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock('../../../../platform/tauri/harness/events.js', () => ({ onHarnessEvent: events.listen }));

type Event = HarnessEventEnvelope['event'];
let emit: (event: Event) => void;
let reports: Array<[string, string]>;
const report = (kind: string, text: string): void => { reports.push([kind, text]); };
const tool = (id: string, status = 'succeeded'): Event => ({ kind: 'activity', itemId: id, label: 'bash', status }) as Event;
const reply = (text: string): Event => ({ kind: 'message_completed', itemId: 'm', text }) as Event;
const finished: Event = { kind: 'turn', status: 'completed', nativeTurnId: 't' } as Event;

beforeEach(() => {
  vi.useFakeTimers();
  reports = [];
  events.listen.mockReset();
  events.listen.mockImplementation(async (listener: (event: HarnessEventEnvelope) => void) => {
    emit = (event) => listener({ sessionId: 's1', event } as HarnessEventEnvelope);
    return vi.fn();
  });
});

test('a long task is not abandoned while the agent keeps working: only silence ends the wait', async () => {
  const done = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report, deadlineMs: 1_000 });
  await vi.advanceTimersByTimeAsync(0);
  for (let i = 0; i < 20; i += 1) {
    await vi.advanceTimersByTimeAsync(600);
    emit(tool(`t${i}`, 'started'));
  }
  expect(reports.filter(([kind]) => kind === 'failed')).toEqual([]);
  emit(reply('All finished.'));
  emit(finished);
  await done;
  expect(reports.at(-1)).toEqual(['done', 'All finished.']);
});

test('after the agent goes quiet for the whole deadline it is reported once as taking too long', async () => {
  const done = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report, deadlineMs: 1_000 });
  await vi.advanceTimersByTimeAsync(0);
  emit(tool('a', 'started'));
  await vi.advanceTimersByTimeAsync(999);
  expect(reports.filter(([kind]) => kind === 'failed')).toEqual([]);
  await vi.advanceTimersByTimeAsync(2);
  await done;
  expect(reports.filter(([kind]) => kind === 'failed')).toEqual([['failed', TOO_LONG]]);
});

test('waiting for the person is not the agent being slow: the clock stops until work resumes', async () => {
  const done = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report, deadlineMs: 1_000 });
  await vi.advanceTimersByTimeAsync(0);
  emit({ kind: 'approval_request', nativeRequestId: 'r', title: 'Run', detail: '' } as unknown as Event);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reports.filter(([kind]) => kind === 'failed')).toEqual([]);
  emit(reply('Approved and done.'));
  emit(finished);
  await done;
  expect(reports.at(-1)).toEqual(['done', 'Approved and done.']);
});

// Fail-before-fix: a request spoken while the agent is still on the last one is refused by the engine before
// it is saved. It used to be reported as a failure; it is not one, and the person should hear what to do.
test('a request refused because the conversation is still working is told as busy, not as a failure', async () => {
  const refusal = { code: 'conversation_busy', message: 'This coding conversation is already working.', retryable: false };
  const spoken: Array<[string, string]> = [];

  await runAdmittedTurn({
    admit: async () => ({ sessionId: 's1', submit: async () => { throw refusal; } }),
    report: (kind, text) => { spoken.push([kind, text]); },
  });

  expect(spoken).toEqual([['done', BUSY_SENTENCE]]);
});

test('any other send failure is still reported as a failure', async () => {
  const spoken: Array<[string, string]> = [];

  await runAdmittedTurn({
    admit: async () => ({ sessionId: 's1', submit: async () => { throw new Error('nope'); } }),
    report: (kind, text) => { spoken.push([kind, text]); },
  });

  expect(spoken).toEqual([['failed', "I couldn't send that to the agent."]]);
});

// Fail-before-fix: progress reports are capped at six per turn and all six go in the first minute, so the
// voice host's own silence clock (25 minutes) was never restarted again. A busy hour-long task was declared
// "too long" by the host while the agent was working normally.
test('the voice host hears from a long task regularly, even after the progress cap is used up', async () => {
  const stamps: number[] = [];
  let clock = 0;
  const done = runDelegatedTurn({
    sessionId: 's1', submit: async () => undefined, now: () => clock, deadlineMs: 24 * 60 * 60_000,
    report: (kind) => { if (kind === 'progress') stamps.push(clock); },
  });
  await vi.advanceTimersByTimeAsync(0);
  for (let i = 0; i < 120; i += 1) {
    clock += 30_000;
    emit({ kind: 'activity', itemId: `t${i}`, label: `step ${i}`, status: 'started' } as Event);
  }
  emit(finished);
  await done;
  expect(clock).toBe(60 * 60_000);
  const gaps = stamps.slice(1).map((at, i) => at - stamps[i]!);
  expect(stamps.at(-1)! - stamps[0]!).toBeGreaterThan(50 * 60_000);
  expect(Math.max(...gaps)).toBeLessThanOrEqual(KEEPALIVE_MS + 30_000);
});
