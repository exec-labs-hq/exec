import { expect, test } from 'vitest';

import type { LoopRun } from '../contracts.js';
import { appendRunPage } from '../run-page.js';

const run = (id: string): LoopRun => ({
  id,
  loopId: 'loop_1',
  projectId: 'project_1',
  triggerKind: 'schedule',
  status: 'ready',
  scheduledForMs: null,
  version: 1,
  definitionVersion: 1,
  name: id,
  maxRunSeconds: 60,
  deadlineAtMs: null,
  startedAtMs: null,
  terminalAtMs: null,
  reasonCode: null,
  createdAtMs: 1,
  updatedAtMs: 1,
});

test('cursor pages retain existing rows and filter their overlapping boundary', () => {
  const first = [run('run_3'), run('run_2')];
  expect(appendRunPage(first, [run('run_2'), run('run_1')]).map((entry) => entry.id)).toEqual([
    'run_3',
    'run_2',
    'run_1',
  ]);
});
