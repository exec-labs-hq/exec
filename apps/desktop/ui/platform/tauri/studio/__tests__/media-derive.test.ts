import { afterEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn(), emit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ emit: native.emit }));

const original = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  native.invoke.mockReset();
  native.emit.mockClear();
  if (original) Object.defineProperty(window, '__TAURI_INTERNALS__', original);
  else Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});

function desktop() {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
}

test('studioMediaDeriveStatus invokes studio_media_derive_status via invokeFinite with exact snake_case args', async () => {
  desktop();
  const { studioMediaDeriveStatus, STUDIO_MEDIA_DERIVE_STATUS_MAX_HASHES } = await import('../media.js');
  const hash = 'a'.repeat(40);
  const expected = { [hash]: { poster: 'ready', sprite: 'queued', peaks: 'missing', proxy: 'missing' } };
  native.invoke.mockResolvedValueOnce(expected);

  const result = await studioMediaDeriveStatus({ project_id: 'cp_11111111-2222-3333-4444-555555555555', hashes: [hash] });
  expect(result).toEqual(expected);
  expect(native.invoke).toHaveBeenCalledExactlyOnceWith('studio_media_derive_status', {
    project_id: 'cp_11111111-2222-3333-4444-555555555555',
    hashes: [hash],
  });

  // Enforces the 64-hash ceiling before invoking native.
  const tooMany = Array.from({ length: STUDIO_MEDIA_DERIVE_STATUS_MAX_HASHES + 1 }, () => hash);
  await expect(
    studioMediaDeriveStatus({ project_id: 'cp_11111111-2222-3333-4444-555555555555', hashes: tooMany }),
  ).rejects.toThrow('Too many');
  expect(native.invoke).toHaveBeenCalledTimes(1);
});

test('studioMediaDeriveStatus refuses in browser preview without calling invoke', async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  const { studioMediaDeriveStatus } = await import('../media.js');
  await expect(
    studioMediaDeriveStatus({ project_id: 'cp_11111111-2222-3333-4444-555555555555', hashes: ['a'.repeat(40)] }),
  ).rejects.toThrow('browser preview');
  expect(native.invoke).not.toHaveBeenCalled();
});
