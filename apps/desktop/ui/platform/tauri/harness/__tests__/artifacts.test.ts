import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), invokeFinite: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview preserves artifact fallback values and unavailable local reads', async () => {
  const api = await import('../artifacts.js');

  await expect(api.readHarnessArtifactRange('artifact_1', 0, 64)).rejects.toThrow(
    'Local output is unavailable in the browser preview.',
  );
  await expect(api.getHarnessItemArtifacts('item_1')).resolves.toEqual([]);
  await expect(api.saveHarnessArtifactCopy('artifact_1', 'output.txt')).resolves.toBe(false);
  await expect(api.openHarnessArtifactLocal('artifact_1')).rejects.toThrow(
    'Local output is unavailable in the browser preview.',
  );
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
  expect(mocks.invoke).not.toHaveBeenCalled();
});

test('native artifact calls preserve finite reads and the no-watchdog save sheet', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue(undefined);
  mocks.invoke.mockResolvedValue(true);
  const api = await import('../artifacts.js');

  await api.readHarnessArtifactRange('artifact_1', 1024, 4096);
  await api.getHarnessItemArtifacts('item_1');
  await api.openHarnessArtifactLocal('artifact_1');
  await api.saveHarnessArtifactCopy('artifact_1', 'output.txt');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['harness_artifact_read_range', { artifact_id: 'artifact_1', offset: 1024, length: 4096 }],
    ['harness_item_artifacts', { item_id: 'item_1' }],
    ['harness_artifact_open_local', { artifact_id: 'artifact_1' }],
  ]);
  expect(mocks.invoke).toHaveBeenCalledWith('harness_artifact_save_copy', {
    artifact_id: 'artifact_1',
    suggested_name: 'output.txt',
  });
});
