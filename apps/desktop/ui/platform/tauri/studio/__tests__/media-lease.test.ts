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

const PROJECT = 'cp_11111111-2222-3333-4444-555555555555';
const HASH = 'a'.repeat(40);
const TOKEN = 'b'.repeat(64);

test('studioMediaLease invokes studio_media_lease via invokeFinite and validates inputs', async () => {
  desktop();
  const mod = await import('../media.js');
  expect(typeof mod.studioMediaLease).toBe('function');
  native.invoke.mockResolvedValueOnce({ token: TOKEN, expiresInMs: 60_000 });

  const lease = await mod.studioMediaLease({ project_id: PROJECT, hash: HASH });
  expect(lease).toEqual({ token: TOKEN, expiresInMs: 60_000 });
  expect(native.invoke).toHaveBeenCalledExactlyOnceWith('studio_media_lease', {
    project_id: PROJECT,
    hash: HASH,
  });

  await expect(mod.studioMediaLease({ project_id: 'invalid', hash: HASH })).rejects.toThrow();
  await expect(mod.studioMediaLease({ project_id: PROJECT, hash: 'short' })).rejects.toThrow();
  expect(native.invoke).toHaveBeenCalledTimes(1);
});

test('studioMediaLease refuses in browser preview and studioMediaLeasedSource builds strict URLs', async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  const mod = await import('../media.js');
  await expect(mod.studioMediaLease({ project_id: PROJECT, hash: HASH })).rejects.toThrow(
    'browser preview',
  );
  expect(native.invoke).not.toHaveBeenCalled();

  expect(
    mod.studioMediaLeasedSource(PROJECT, HASH, { kind: 'original', ext: 'mp4' }, TOKEN),
  ).toBe(`exec-studio://${PROJECT}/${HASH}.mp4?lease=${TOKEN}`);
  expect(
    mod.studioMediaLeasedSource(PROJECT, HASH, { kind: 'original', ext: 'mp3' }, TOKEN),
  ).toBe(`exec-studio://${PROJECT}/${HASH}.mp3?lease=${TOKEN}`);
  expect(mod.studioMediaLeasedSource(PROJECT, HASH, { kind: 'proxy' }, TOKEN)).toBe(
    `exec-studio://${PROJECT}/derived/${HASH}/proxy-v1.mp4?lease=${TOKEN}`,
  );

  // Rejects image extensions, invalid project IDs, invalid hashes, or malformed tokens.
  expect(
    mod.studioMediaLeasedSource(PROJECT, HASH, { kind: 'original', ext: 'png' }, TOKEN),
  ).toBeNull();
  expect(
    mod.studioMediaLeasedSource('bad', HASH, { kind: 'original', ext: 'mp4' }, TOKEN),
  ).toBeNull();
  expect(
    mod.studioMediaLeasedSource(PROJECT, HASH, { kind: 'original', ext: 'mp4' }, 'bad-token'),
  ).toBeNull();
});
