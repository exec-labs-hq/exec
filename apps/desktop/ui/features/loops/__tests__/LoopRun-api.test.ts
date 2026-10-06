import { afterEach, expect, test, vi } from 'vitest';
import { runPage } from './LoopRun-fixtures.js';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));
vi.mock('../../../platform/tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));
afterEach(() => vi.clearAllMocks());

test('Run snapshots are decoded and read with owner-scoped IDs', async () => {
  const { loopRunGet } = await import('../api/run-page.js');
  mocks.invokeFinite.mockResolvedValue(runPage());
  await expect(loopRunGet('loop-1', 'run-1')).resolves.toEqual(runPage());
  expect(mocks.invokeFinite).toHaveBeenCalledWith('loop_run_get', { loop_id: 'loop-1', run_id: 'run-1' });
});

test('a mismatched Run or malformed answer authority is never rendered', async () => {
  const { loopRunGet } = await import('../api/run-page.js');
  mocks.invokeFinite.mockResolvedValue(runPage({ run: { ...runPage().run, id: 'another-run' } }));
  await expect(loopRunGet('loop-1', 'run-1')).rejects.toThrow();
  mocks.invokeFinite.mockResolvedValue({ ...runPage(), resume: { allowed: 'yes' } });
  await expect(loopRunGet('loop-1', 'run-1')).rejects.toThrow();
});

test('resume uses one request receipt and the private Console start operation', async () => {
  const { loopRunResume } = await import('../api/run-page.js');
  mocks.invokeFinite.mockResolvedValue({ runId: 'run-2', admitted: true, reasonCode: null });
  await expect(loopRunResume('loop-1', 'pursuit-1', 'request-1', 'Use registry A.')).resolves.toEqual({ runId: 'run-2', admitted: true, reasonCode: null });
  expect(mocks.invokeFinite).toHaveBeenCalledWith('loop_run_start', { loop_id: 'loop-1', resume_pursuit_id: 'pursuit-1', request_id: 'request-1', message: 'Use registry A.' });
});
