import { afterEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn(), emit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ emit: native.emit }));

const original = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
afterEach(() => {
  vi.resetModules();
  native.invoke.mockReset();
  if (original) Object.defineProperty(window, '__TAURI_INTERNALS__', original);
  else Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});

async function load() {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
  return import('../image-default.js');
}

// New wrapper: nothing earlier to be RED against.
test('reads and writes the device default through the two native commands', async () => {
  const { studioImageDefault, studioImageDefaultSet } = await load();
  native.invoke.mockResolvedValueOnce({ model: 'vendor:alpha' });
  expect(await studioImageDefault()).toBe('vendor:alpha');
  expect(native.invoke).toHaveBeenLastCalledWith('studio_image_default', {});
  native.invoke.mockResolvedValueOnce({ model: null });
  expect(await studioImageDefaultSet(null)).toBeNull();
  expect(native.invoke).toHaveBeenLastCalledWith('studio_image_default_set', { model: null });
});

test('a malformed reply is refused, never read as no default', async () => {
  const { studioImageDefault } = await load();
  for (const reply of [null, [], {}, { model: '' }, { model: 7 }]) {
    native.invoke.mockResolvedValueOnce(reply);
    await expect(studioImageDefault()).rejects.toThrow("Couldn't load the default image model");
  }
});
