import { expect, test } from 'vitest';

import type { LoopRun, LoopView } from '../contracts.js';
import {
  loopProjectOptions,
  loopStateCounts,
  loopTypeCounts,
  visibleLoops,
} from '../loop-index-filters.js';

function loop(overrides: Partial<LoopView> = {}): LoopView {
  return {
    id: 'loop_1',
    organizationId: 'org_1',
    projectId: 'project_1',
    projectName: 'Exec desktop',
    name: 'Dependency drift',
    objective: 'Inspect dependency updates and flag breaking changes.',
    type: 'scheduled',
    state: 'enabled',
    schedule: { localTime: '09:00', weekdays: 0b001_1111, timezone: 'UTC' },
    maxRunSeconds: 7200,
    version: 1,
    nextDueAtMs: null,
    createdAtMs: 1,
    updatedAtMs: 1,
    latestRun: null,
    latestDecision: null,
    syncState: 'synced',
    ...overrides,
  };
}

function run(status: LoopRun['status']): LoopRun {
  return {
    id: 'run_1', loopId: 'loop_1', projectId: 'project_1', triggerKind: 'schedule', status,
    scheduledForMs: null, version: 1, definitionVersion: 1, name: 'Dependency drift',
    maxRunSeconds: 7200, deadlineAtMs: null, startedAtMs: null, terminalAtMs: null,
    reasonCode: null, createdAtMs: 1, updatedAtMs: 1,
  };
}

test('index filters retain server order while applying Project, state, type, and query predicates', () => {
  const loops = [
    loop(),
    loop({
      id: 'loop_2',
      projectId: 'project_2',
      projectName: 'API gateway',
      name: 'Failure triage',
      objective: 'Collect failures into actionable groups.',
      type: 'goal',
      state: 'paused',
    }),
    loop({
      id: 'loop_3',
      name: 'Release readiness',
      latestRun: run('blocked'),
    }),
  ];

  expect(visibleLoops({ loops, query: 'release', state: 'all', type: 'all' }).map((entry) => entry.id)).toEqual(['loop_3']);
  expect(visibleLoops({ loops, query: '', state: 'paused', type: 'goal' }).map((entry) => entry.id)).toEqual(['loop_2']);
  expect(loops.map((entry) => entry.id)).toEqual(['loop_1', 'loop_2', 'loop_3']);
});

test('index selector options and counts remain derived from the current Loop list', () => {
  const loops = [
    loop(),
    loop({ id: 'loop_2', projectId: 'project_2', projectName: 'API gateway', type: 'goal', state: 'paused' }),
    loop({ id: 'loop_3', latestRun: run('blocked') }),
  ];

  expect(loopProjectOptions(loops)).toEqual([
    { value: 'project_2', label: 'API gateway' },
    { value: 'project_1', label: 'Exec desktop' },
  ]);
  expect(loopTypeCounts(loops)).toEqual({ goal: 1, scheduled: 2 });
  expect(loopStateCounts(loops)).toEqual({ all: 3, active: 1, 'needs-attention': 1, paused: 1 });
});
