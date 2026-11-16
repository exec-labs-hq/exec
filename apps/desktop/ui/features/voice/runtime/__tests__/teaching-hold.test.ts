import { expect, test } from 'vitest';
import { holdWhileTeaching } from '../teaching-hold.js';

const flushTicks = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

test('drops status while a lesson is active instead of holding it, while say and done wait in order', async () => {
  const gate = Promise.withResolvers<void>();
  const emitted: Array<[string, string]> = [];
  const held = holdWhileTeaching(
    (kind, text) => {
      emitted.push([kind, text]);
    },
    { settled: () => gate.promise },
    'conv-1',
  );

  held.report('status', 'The agent said: "Checking.". Latest step: Read a.ts.');
  held.report('say', 'Waiting for approval.');
  held.report('status', 'Latest step: Edited b.ts.');
  held.report('done', 'All finished.');

  await flushTicks();
  expect(emitted).toEqual([]);

  gate.resolve();
  await held.flush();
  expect(emitted).toEqual([
    ['say', 'Waiting for approval.'],
    ['done', 'All finished.'],
  ]);
});

test('passes status through when no lesson is active', async () => {
  const emitted: Array<[string, string]> = [];
  const held = holdWhileTeaching(
    (kind, text) => {
      emitted.push([kind, text]);
    },
    { settled: async () => { await Promise.all([]); } },
    'conv-1',
  );

  held.report('status', 'Latest step: Read a.ts.');
  await flushTicks();
  expect(emitted).toEqual([['status', 'Latest step: Read a.ts.']]);
});

test('a lesson the person cut short ends the request quietly but still tells a failure', async () => {
  const emitted: Array<[string, string]> = [];
  const held = holdWhileTeaching(
    (kind, text) => {
      emitted.push([kind, text]);
    },
    { settled: async () => { await Promise.all([]); } },
    'conv-1',
    () => true,
  );

  held.report('say', 'Waiting for approval.');
  held.report('done', 'So that is the summary.');
  held.report('failed', 'The agent stopped.');
  await held.flush();

  expect(emitted).toEqual([
    ['say', 'Waiting for approval.'],
    ['done', ''],
    ['failed', 'The agent stopped.'],
  ]);
});
