import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview supplies the stable project folder without a native call', async () => {
  const { pickFolder } = await import('../picker.js');

  await expect(pickFolder('Choose a project folder')).resolves.toBe('/mock/repositories');
  expect(mocks.invoke).not.toHaveBeenCalled();
});

test('native project picker remains a person-paced direct invoke', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invoke.mockResolvedValue('/projects/exec');
  const { pickFolder } = await import('../picker.js');

  await expect(pickFolder('Choose a project folder')).resolves.toBe('/projects/exec');
  await expect(pickFolder()).resolves.toBe('/projects/exec');
  expect(mocks.invoke.mock.calls).toEqual([
    ['pick_folder', { title: 'Choose a project folder' }],
    ['pick_folder', { title: undefined }],
  ]);
});
