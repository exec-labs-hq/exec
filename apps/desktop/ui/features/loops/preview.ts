import type { LoopRun, LoopView } from './model/contracts.js';

/** Browser-only fixtures for reviewing Loop surfaces without a native store. */
export const getPreviewLoops = (): LoopView[] => {
  const now = Date.now();
  const hour = 3_600_000;
  const base = {
    organizationId: 'org_dev',
    maxRunSeconds: 7200,
    version: 1,
    createdAtMs: now - 96 * hour,
    updatedAtMs: now - hour,
    latestDecision: null,
    syncState: 'synced' as const,
  };
  const run = (overrides: Partial<LoopRun>): LoopRun => ({
    id: 'run_dev_1',
    loopId: 'loop_dev_1',
    projectId: 'repository-1',
    triggerKind: 'schedule',
    status: 'ready',
    scheduledForMs: now - hour,
    version: 1,
    definitionVersion: 1,
    name: 'Dependency drift',
    maxRunSeconds: 7200,
    deadlineAtMs: now + hour,
    startedAtMs: now - hour,
    terminalAtMs: null,
    reasonCode: null,
    createdAtMs: now - hour,
    updatedAtMs: now - hour,
    ...overrides,
  });
  return [
    {
      ...base,
      id: 'loop_dev_1',
      projectId: 'repository-1',
      projectName: 'Exec',
      name: 'Dependency drift',
      objective:
        'Check every direct dependency for a newer release, summarise what changed, and flag anything with a breaking note.',
      type: 'scheduled',
      state: 'enabled',
      schedule: { localTime: '01:00', weekdays: 0b111_1111, timezone: 'Asia/Calcutta' },
      nextDueAtMs: now + 9 * hour,
      latestRun: run({}),
    },
    {
      ...base,
      id: 'loop_dev_2',
      projectId: 'repository-1',
      projectName: 'Exec',
      name: 'Flaky test sweep',
      objective: 'Run the desktop suite three times and report every test that did not agree with itself.',
      type: 'scheduled',
      state: 'enabled',
      schedule: { localTime: '09:30', weekdays: 0b001_1111, timezone: 'Asia/Calcutta' },
      nextDueAtMs: now + 20 * hour,
      latestRun: run({
        id: 'run_dev_2',
        loopId: 'loop_dev_2',
        name: 'Flaky test sweep',
        status: 'queued',
        reasonCode: 'project_at_capacity',
      }),
    },
    {
      ...base,
      id: 'loop_dev_3',
      projectId: 'repository-2',
      projectName: 'execd',
      name: 'Audio callback budget audit',
      objective: 'Measure worst-case time spent in the render callback and report anything over budget.',
      type: 'goal',
      state: 'enabled',
      schedule: null,
      nextDueAtMs: null,
      latestRun: run({
        id: 'run_dev_3',
        loopId: 'loop_dev_3',
        projectId: 'repository-2',
        name: 'Audio callback budget audit',
        status: 'blocked',
        reasonCode: 'workspace_repair_required',
        triggerKind: 'run_now',
      }),
    },
    {
      ...base,
      id: 'loop_dev_4',
      projectId: 'repository-2',
      projectName: 'execd',
      name: 'Weekly release notes',
      objective: 'Collect merged work since the last tag and draft the release notes.',
      type: 'scheduled',
      state: 'paused',
      schedule: { localTime: '17:00', weekdays: 0b000_0100, timezone: 'Asia/Calcutta' },
      nextDueAtMs: null,
      latestRun: null,
    },
  ];
};
