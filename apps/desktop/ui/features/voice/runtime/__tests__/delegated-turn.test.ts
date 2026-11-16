import { beforeEach, expect, test, vi } from 'vitest';
import type { HarnessEventEnvelope } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import {
  MAX_PROGRESS_REPORTS,
  NEEDS_APPROVAL,
  PROGRESS_GAP_MS,
  TOO_LONG,
  runDelegatedTurn,
} from '../delegated-turn.js';

const events = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock('../../../../platform/tauri/harness/events.js', () => ({ onHarnessEvent: events.listen }));

type Event = HarnessEventEnvelope['event'];
let emit: (event: Event, sessionId?: string) => void;
let stopListening: ReturnType<typeof vi.fn>;
let reports: Array<[string, string]>;
const report = (kind: string, text: string): void => { reports.push([kind, text]); };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  reports = [];
  stopListening = vi.fn();
  events.listen.mockReset();
  events.listen.mockImplementation(async (listener: (event: HarnessEventEnvelope) => void) => {
    emit = (event, sessionId = 's1') => listener({ sessionId, event } as HarnessEventEnvelope);
    return stopListening;
  });
});

const activity = (label: string): Event =>
  ({ kind: 'activity', itemId: label, label, status: 'started' }) as Event;
const reply = (text: string): Event => ({ kind: 'message_completed', itemId: 'm', text }) as Event;
const turn = (status: string): Event => ({ kind: 'turn', status, nativeTurnId: 't' }) as Event;

test('the agent finishing is reported as done with what it wrote', async () => {
  const done = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report });
  await settle();
  emit(reply('There are twelve files.'));
  emit(turn('completed'));
  await done;
  expect(reports).toEqual([['done', 'There are twelve files.']]);
  expect(stopListening).toHaveBeenCalledOnce();
});

test('listening starts before the request is sent, so the first events cannot be missed', async () => {
  const order: string[] = [];
  events.listen.mockImplementation(async () => { order.push('listen'); return stopListening; });
  await runDelegatedTurn({
    sessionId: 's1',
    submit: async () => { order.push('submit'); throw new Error('stop here'); },
    report,
  });
  expect(order).toEqual(['listen', 'submit']);
});

test('a request that cannot be sent is reported in plain words, never with the raw error', async () => {
  await runDelegatedTurn({
    sessionId: 's1',
    submit: async () => { throw new Error('ECONNRESET /Users/someone/private'); },
    report,
  });
  expect(reports).toEqual([['failed', "I couldn't send that to the agent."]]);
  expect(stopListening).toHaveBeenCalledOnce();
});

test('a failed turn is reported with its reason, and a stopped or finished-silent one plainly', async () => {
  for (const [terminal, expected] of [
    [{ kind: 'error', failure: { code: 'x' } }, /./],
    [turn('failed'), /couldn't finish/],
    [turn('interrupted'), /stopped before it finished/],
  ] as const) {
    reports = [];
    const run = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report });
    await settle();
    emit(terminal as unknown as Event);
    await run;
    expect(reports[0]![0]).toBe('failed');
    expect(reports[0]![1]).toMatch(expected);
  }
  reports = [];
  const quiet = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report });
  await settle();
  emit(turn('completed'));
  await quiet;
  expect(reports).toEqual([['done', 'The agent finished without a written reply.']]);
});

test('an interrupt caused by voice stop_task settles silently without a failure report', async () => {
  const run = runDelegatedTurn({
    sessionId: 's1',
    submit: async () => undefined,
    report,
    stoppedByVoice: () => true,
  });
  await settle();
  emit(turn('interrupted'));
  await run;
  expect(reports).toEqual([['done', '']]);
});

test('only events from the conversation that was asked are followed', async () => {
  const run = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report });
  await settle();
  emit(reply('someone else'), 's2');
  emit(turn('completed'), 's2');
  emit(reply('mine'));
  emit(turn('completed'));
  await run;
  expect(reports).toEqual([['done', 'mine']]);
});

test('an approval request is passed on once and the wait continues to the real result', async () => {
  const run = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report });
  await settle();
  emit({ kind: 'approval_request', requestId: 'r' } as unknown as Event);
  emit({ kind: 'approval_request', requestId: 'r2' } as unknown as Event);
  expect(reports).toEqual([['say', NEEDS_APPROVAL]]);
  emit(reply('Approved and done.'));
  emit(turn('completed'));
  await run;
  expect(reports.at(-1)).toEqual(['done', 'Approved and done.']);
});

test('progress is spaced out, never repeated, and capped', async () => {
  let clock = 0;
  const run = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report, now: () => clock });
  await settle();
  emit(activity('Reading files'));
  emit(activity('Reading files'));
  clock += 100;
  emit(activity('Too soon'));
  for (let i = 0; i < 12; i += 1) {
    clock += PROGRESS_GAP_MS + 1;
    emit(activity(`Step ${Math.floor(i / 2)}`)); // each label arrives twice, a full gap apart
  }
  emit(turn('completed'));
  await run;
  const progress = reports.filter(([kind]) => kind === 'progress');
  expect(progress).toHaveLength(MAX_PROGRESS_REPORTS);
  expect(progress[0]).toEqual(['progress', 'Reading files']);
  expect(progress.map((p) => p[1])).not.toContain('Too soon');
  const labels = progress.map((p) => p[1]);
  expect(new Set(labels).size).toBe(labels.length);
});

test('a turn that never ends is reported on a deadline and the listener released', async () => {
  await runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report, deadlineMs: 20 });
  expect(reports).toEqual([['failed', TOO_LONG]]);
  expect(stopListening).toHaveBeenCalledOnce();
});

test('if the event stream cannot be opened the request is not sent and the person is told', async () => {
  events.listen.mockRejectedValue(new Error('down'));
  const submit = vi.fn();
  await runDelegatedTurn({ sessionId: 's1', submit, report });
  expect(submit).not.toHaveBeenCalled();
  expect(reports[0]![0]).toBe('failed');
});

const delta = (text: string, itemId = 'm'): Event => ({ kind: 'message_delta', itemId, text }) as Event;

test('the Console is told once, as soon as the agent begins a lesson, even when the words arrive in pieces', async () => {
  const onLesson = vi.fn();
  const done = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report, onLesson });
  await settle();
  emit(delta('Sure, here you go.\n\n```exec-'));
  emit(delta('ui\n<les'));
  expect(onLesson).not.toHaveBeenCalled();
  emit(delta('son title="T">'));
  expect(onLesson).toHaveBeenCalledOnce();
  emit(delta('<scene say="One."></scene>'));
  emit(reply('Sure.\n\n```exec-ui\n<lesson title="T"></lesson>\n```'));
  emit(turn('completed'));
  await done;
  expect(onLesson).toHaveBeenCalledOnce();
});

test('a lesson is noticed in a later message of the turn, not only the first', async () => {
  const onLesson = vi.fn();
  const done = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report, onLesson });
  await settle();
  emit(reply('Let me think about how to show that.'));
  emit(delta('```exec-ui\n<lesson title="T">', 'second'));
  expect(onLesson).toHaveBeenCalledOnce();
  emit(turn('completed'));
  await done;
});

test('an ordinary answer, a view that is not a lesson, or the word lesson in prose never opens anything', async () => {
  const onLesson = vi.fn();
  const done = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report, onLesson });
  await settle();
  emit(delta('That is a <lesson> tag in html.'));
  emit(delta('```exec-ui\n<card title="Plan"></card>\n```', 'other'));
  emit(reply('Done.'));
  emit(turn('completed'));
  await done;
  expect(onLesson).not.toHaveBeenCalled();
});

test('discussing exec-ui and <lesson> in prose, foreign fences, or prefix tags never opens the Console, while <Lesson> does', async () => {
  const onLesson = vi.fn();
  const done = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report, onLesson });
  await settle();
  emit(delta('In `exec-ui`, use `<lesson title="T">` to teach.', 'prose'));
  emit(delta('````markdown\n```exec-ui\n<lesson title="Example"></lesson>\n```\n````', 'example'));
  emit(delta('```exec-ui\n<lessonnote title="Note"></lessonnote>\n```', 'prefix'));
  expect(onLesson).not.toHaveBeenCalled();
  emit(delta('```exec-ui\n<Lesson title="Real">', 'real'));
  expect(onLesson).toHaveBeenCalledOnce();
  emit(turn('completed'));
  await done;
});

test('reads v2 assistant.message item_upsert without message_completed and never double-counts streamed deltas (B4)', async () => {
  const onLesson = vi.fn();
  const done = runDelegatedTurn({ sessionId: 's1', submit: async () => undefined, report, onLesson });
  await settle();

  const fullLesson = 'Here is why.\n\n```exec-ui\n<lesson title="Ice"><scene say="Ice crystals spread out."><text>Less dense</text></scene></lesson>\n```\n\nWant another example?';
  // Working reservation with empty text is ignored, then v2 item_upsert arrives without message_delta.
  emit({
    kind: 'item_upsert',
    canonicalKey: 'message/m1',
    nativeItemId: 'm1',
    revision: 0,
    semanticType: 'assistant.message',
    normalizedStatus: 'working',
    blocks: [],
  } as unknown as Event);
  emit({
    kind: 'item_upsert',
    canonicalKey: 'message/m1',
    nativeItemId: 'm1',
    revision: 1,
    semanticType: 'assistant.message',
    normalizedStatus: 'succeeded',
    blocks: [{ contentModelVersion: 1, blockKey: 'b0', ordinal: 0, revision: 1, semanticType: 'assistant.text', complete: true, storage: { kind: 'inline_text', text: fullLesson } }],
  } as unknown as Event);
  expect(onLesson).toHaveBeenCalledOnce();

  // Second message in the same turn streams deltas AND finishes with durable v2 item_upsert: must not double-count.
  emit(delta('Final ', 'm2'));
  emit(delta('summary.', 'm2'));
  emit({
    kind: 'item_upsert',
    canonicalKey: 'message/m2',
    nativeItemId: 'm2',
    revision: 1,
    semanticType: 'assistant.message',
    normalizedStatus: 'succeeded',
    blocks: [{ contentModelVersion: 1, blockKey: 'b0', ordinal: 0, revision: 1, semanticType: 'assistant.text', complete: true, storage: { kind: 'inline_text', text: 'Final summary.' } }],
  } as unknown as Event);
  emit(turn('completed'));
  await done;
  expect(reports).toEqual([['done', 'Final summary.']]);
});
