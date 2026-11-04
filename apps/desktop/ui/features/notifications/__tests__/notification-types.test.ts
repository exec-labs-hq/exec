import { expect, test } from 'vitest';
import { notificationView, type Notification } from '../model/notification-types.js';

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
  expect(notificationView({ ...row('personal.work.ready'), shape: 'event', severity: 'info' })).toMatchObject({ headline: 'Work finished', needsAction: false });
});
