import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const bus = vi.hoisted(() => ({ handlers: new Map<string, (ev: unknown) => void>() }));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, cb: (ev: unknown) => void) => {
    bus.handlers.set(name, cb);
    return () => bus.handlers.delete(name);
  }),
}));
vi.mock('../../../platform/tauri/studio/export.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  studioExportStatus: vi.fn(async () => ({ state: 'preparing', pct: 0 })),
}));

import { getProjectExportActivity, retainExportActivityBus } from '../runtime/export-activity-bus.js';
import { resetExportActivityForTests, trackProjectExportStart } from '../runtime/useExportActivity.js';

let release: () => void;
beforeEach(async () => {
  bus.handlers.clear();
  resetExportActivityForTests();
  release = retainExportActivityBus(true);
  await Promise.resolve();
});
afterEach(() => {
  release();
  resetExportActivityForTests();
});

test('trackProjectExportStart preserves terminal or further-progressed state for the same jobId', () => {
  bus.handlers.get('studio://export')?.({
    jobId: 'exp_fast',
    projectId: 'cp_1',
    state: 'done',
    pct: 100,
    output: { handle: 'h', projectId: 'cp_1', fileName: 'out.mp4', bytes: 10, durationMs: 1000, planHash: 'hash_1' },
  });
  trackProjectExportStart('cp_1', 'exp_fast', 'hash_1');
  expect(getProjectExportActivity('cp_1')).toMatchObject({
    jobId: 'exp_fast',
    state: 'done',
    pct: 100,
    startedPlanHash: 'hash_1',
  });
});

test('trackProjectExportStart does not resurrect a job whose cancellation event arrived first', () => {
  bus.handlers.get('studio://export')?.({
    jobId: 'exp_cancelled',
    projectId: 'cp_1',
    state: 'cancelled',
    pct: 0,
  });
  trackProjectExportStart('cp_1', 'exp_cancelled', 'hash_2');
  expect(getProjectExportActivity('cp_1')).toBeNull();
});
