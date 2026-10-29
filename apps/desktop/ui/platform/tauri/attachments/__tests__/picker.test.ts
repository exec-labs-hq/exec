import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview offers no files and makes no native call', async () => {
  const { pickAttachments } = await import('../picker.js');

  await expect(pickAttachments()).resolves.toEqual([]);
  expect(mocks.invoke).not.toHaveBeenCalled();
});

test('the native picker is a person-paced direct invoke that returns the chosen paths', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invoke.mockResolvedValue(['/Users/me/spec.pdf', '/Users/me/shot.png']);
  const { pickAttachments } = await import('../picker.js');

  await expect(pickAttachments()).resolves.toEqual(['/Users/me/spec.pdf', '/Users/me/shot.png']);
  expect(mocks.invoke.mock.calls).toEqual([['pick_attachments']]);
});
