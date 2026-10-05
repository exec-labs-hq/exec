import type { LoopView } from './model/contracts.js';

/** Browser-only fixtures for reviewing Loops. */
export const getPreviewLoops = (): LoopView[] => {
  const now = Date.now();
  const hour = 3_600_000;
  return [
    {
      id: 'loop_dev_1', projectId: 'repository-1', projectName: 'Exec',
      name: 'Dependency drift', goal: 'Check direct dependencies for newer releases.',
      state: 'enabled',
      schedule: { localTime: '01:00', weekdays: 0b111_1111, timezone: 'Asia/Calcutta' },
      timeLimitSeconds: 7200, version: 1, nextDueAtMs: now + 9 * hour,
    },
    {
      id: 'loop_dev_2', projectId: 'repository-1', projectName: 'Exec',
      name: 'Flaky test sweep', goal: 'Run the desktop suite and report disagreement.',
      state: 'enabled',
      schedule: { localTime: '09:30', weekdays: 0b001_1111, timezone: 'Asia/Calcutta' },
      timeLimitSeconds: 7200, version: 1, nextDueAtMs: now + 20 * hour,
    },
    {
      id: 'loop_dev_3', projectId: 'repository-2', projectName: 'execd',
      name: 'Weekly release notes', goal: 'Collect merged work and draft release notes.',
      state: 'paused',
      schedule: { localTime: '17:00', weekdays: 0b000_0100, timezone: 'Asia/Calcutta' },
      timeLimitSeconds: 7200, version: 1, nextDueAtMs: null,
    },
  ];
};
