import { expect, test } from 'vitest';

import type { LoopView } from '../contracts.js';
import { loopProjectOptions, visibleLoops } from '../loop-index-filters.js';

function loop(overrides: Partial<LoopView> = {}): LoopView {
  return {
    id: 'loop_1',
    projectId: 'project_1',
    projectName: 'Exec desktop',
    name: 'Dependency drift',
    objective: 'Inspect dependency updates and flag breaking changes.',
    state: 'enabled',
    schedule: { localTime: '09:00', weekdays: 0b001_1111, timezone: 'UTC' },
    maxRunSeconds: 7200,
    version: 1,
    nextDueAtMs: null,
    ...overrides,
  };
}

test('index filters retain server order while applying a query predicate', () => {
  const loops = [
    loop(),
    loop({
      id: 'loop_2',
      projectId: 'project_2',
      projectName: 'API gateway',
      name: 'Failure triage',
      objective: 'Collect failures into actionable groups.',
      state: 'paused',
    }),
    loop({
      id: 'loop_3',
      name: 'Release readiness',
    }),
  ];

  expect(visibleLoops({ loops, query: 'release' }).map((entry) => entry.id)).toEqual(['loop_3']);
  expect(visibleLoops({ loops, query: '' }).map((entry) => entry.id)).toEqual(['loop_1', 'loop_2', 'loop_3']);
  expect(loops.map((entry) => entry.id)).toEqual(['loop_1', 'loop_2', 'loop_3']);
});

test('index selector options remain derived from the current Loop list', () => {
  const loops = [
    loop(),
    loop({ id: 'loop_2', projectId: 'project_2', projectName: 'API gateway', state: 'paused' }),
    loop({ id: 'loop_3' }),
  ];

  expect(loopProjectOptions(loops)).toEqual([
    { value: 'project_2', label: 'API gateway' },
    { value: 'project_1', label: 'Exec desktop' },
  ]);
});
