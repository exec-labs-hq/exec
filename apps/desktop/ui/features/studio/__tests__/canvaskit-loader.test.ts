import { expect, test, vi } from 'vitest';

test('two concurrent panes share one initialization and the exact CanvasKit instance', async () => {
  vi.resetModules();
  let complete!: (value: object) => void;
  const loaded = new Promise<object>((resolve) => { complete = resolve; });
  const initialize = vi.fn(() => loaded);
  vi.doMock('@exec-studio/core/canvaskit', () => ({ getCanvasKit: initialize }));
  const { loadStudioCanvasKit } = await import('../runtime/canvaskit-loader.js');
  const a = loadStudioCanvasKit();
  const b = loadStudioCanvasKit();
  expect(b).toBe(a);
  expect(initialize).toHaveBeenCalledOnce();
  const kit = {};
  complete(kit);
  expect(await a).toBe(kit);
  expect(await b).toBe(kit);
  expect(await loadStudioCanvasKit()).toBe(kit);
  expect(initialize).toHaveBeenCalledOnce();
});

test('a failed initialization releases only its own promise so an explicit later mount can retry', async () => {
  vi.resetModules();
  const failed = new Error('fixture initialization failed');
  const kit = {};
  const initialize = vi.fn().mockRejectedValueOnce(failed).mockResolvedValueOnce(kit);
  vi.doMock('@exec-studio/core/canvaskit', () => ({ getCanvasKit: initialize }));
  const { loadStudioCanvasKit } = await import('../runtime/canvaskit-loader.js');
  const a = loadStudioCanvasKit();
  const b = loadStudioCanvasKit();
  expect(b).toBe(a);
  await expect(a).rejects.toBe(failed);
  expect(await loadStudioCanvasKit()).toBe(kit);
  expect(initialize).toHaveBeenCalledTimes(2);
});
