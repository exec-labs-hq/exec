import { expect, test } from 'vitest';
import { notificationView, openCount, shortAgo, type Notification } from '../model/notification-types.js';

function row(kind: string): Notification {
  return { id: 'notice-1', shape: 'alert', source: 'loops', kind, severity: 'action',
    subjectKind: 'run', subjectId: 'run-1', groupKey: null, projectId: null,
    reasonCode: null, params: '{}', itemCount: 1, occurredAtMs: 1,
    resolvedAtMs: null, readAtMs: null };
}

test.each(['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf', 'future.kind'])(
  'unknown notification kind %s renders the safe fallback', (kind) => {
    expect(notificationView(row(kind))).toMatchObject({ title: 'Exec',
      headline: 'Something needs a look', sourceLabel: 'loops', tone: 'accent', action: null });
  },
);

test('own catalog kinds keep their presentation and unknown kinds keep saved display copy', () => {
  expect(notificationView(row('loops.run.ready'))).toMatchObject({
    headline: 'Finished - report ready', sourceLabel: 'Loops', tone: 'success',
    action: { label: 'Open run', route: 'loops' },
  });
  expect(notificationView({ ...row('toString'), params: JSON.stringify({
    display: { title: 'Saved Run', inboxBody: 'Saved result is available.' },
  }) })).toMatchObject({ title: 'Saved Run', headline: 'Saved result is available.', action: null });
});

test('personal kinds present fixed copy and a chat action', () => {
  expect(notificationView(row('personal.work.needs_answer'))).toMatchObject({ headline: 'A task needs your answer', sourceLabel: 'Tasks', needsAction: true, action: { label: 'Open chat' } });
  // The retired kind degrades to an honest row with no action, never a code or "Work finished".
  expect(notificationView({ ...row('personal.work.ready'), shape: 'event', severity: 'info' })).toMatchObject({ headline: 'Something needs a look', action: null, needsAction: false });
});

test('relative time rounds down so it never overstates how long ago', () => {
  const now = 10 * 24 * 60 * 60 * 1000;
  const ago = (ms: number) => shortAgo(now - ms, now);
  expect(ago(59_000)).toBe('just now');
  expect(ago(90 * 60_000)).toBe('1h ago');
  expect(ago(150 * 60_000)).toBe('2h ago');
  expect(ago(23.9 * 3_600_000)).toBe('23h ago');
  expect(ago(47 * 3_600_000)).toBe('yesterday');
  expect(ago(3.9 * 24 * 3_600_000)).toBe('3d ago');
});

test('a producer count includes the producers beneath it and never a lookalike', () => {
  const summary = { unread: 0, openBySource: { loops: 2, 'loops.engine': 1, personal: 4, loopsish: 9 } };
  expect(openCount(summary, 'loops')).toBe(3);
  expect(openCount(summary, 'personal')).toBe(4);
  expect(openCount(summary, 'plans')).toBe(0);
});

test('saved display copy wins, then legacy issue text, then the catalog sentence', () => {
  const params = (value: object) => ({ ...row('loops.run.failed'), params: JSON.stringify(value) });
  expect(notificationView(params({ issue: 'Disk full.', next: 'Free space.', loopName: 'Nightly' })))
    .toMatchObject({ title: 'Nightly', headline: 'Disk full. Free space.' });
  expect(notificationView(params({ display: { title: '  ', inboxBody: 'Saved.' } })))
    .toMatchObject({ title: 'Exec', headline: 'Saved.' });
  expect(notificationView({ ...row('loops.run.failed'), reasonCode: 'time_limit_exceeded' }))
    .toMatchObject({ headline: 'Reached its time limit' });
});

test('a task notice names its task and its state, with the words saved for the inbox', () => {
  const saved = { ...row('personal.work.needs_answer'), params: JSON.stringify({ display: {
    title: 'A task needs your answer', inboxTitle: 'Ship the importer', label: 'Needs your answer',
    inboxBody: 'Keep the old columns during rollout?', nativeBody: 'Open the chat to read the question and reply.',
  } }) };
  expect(notificationView(saved)).toMatchObject({
    title: 'Ship the importer', sourceLabel: 'Needs your answer', headline: 'Keep the old columns during rollout?',
  });
  // Older rows have neither field and keep the producer label and the banner title.
  expect(notificationView({ ...saved, params: JSON.stringify({ display: { title: 'Work finished', inboxBody: 'Done.' } }) }))
    .toMatchObject({ title: 'Work finished', sourceLabel: 'Tasks' });
});
