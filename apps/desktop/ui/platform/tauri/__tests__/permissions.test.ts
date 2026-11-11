import { afterEach, expect, test, vi } from 'vitest';
import type { PermissionSnapshot } from '../event-contract.js';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  invokeFinite: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview fails closed with the unknown permission snapshot', async () => {
  const { permissionStatus, requestPermissionSetup } = await import('../permissions.js');
  const expected: PermissionSnapshot = {
    platform: 'unknown',
    accessibility: 'unknown',
    screenRecording: 'unknown',
    microphone: 'unknown',
    inputMonitoring: 'unknown',
  };

  await expect(permissionStatus()).resolves.toEqual(expected);
  await expect(requestPermissionSetup('screen_recording')).resolves.toEqual(expected);
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
  expect(mocks.invoke).not.toHaveBeenCalled();
});

test('native permission status is finite while OS consent setup stays a direct invoke', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const current: PermissionSnapshot = {
    platform: 'macos',
    accessibility: 'granted',
    screenRecording: 'not_granted',
    microphone: 'unknown',
    inputMonitoring: 'granted',
  };
  const afterSetup: PermissionSnapshot = {
    ...current,
    screenRecording: 'granted',
  };
  mocks.invokeFinite.mockResolvedValue(current);
  mocks.invoke.mockResolvedValue(afterSetup);
  const { permissionStatus, requestPermissionSetup } = await import('../permissions.js');

  await expect(permissionStatus()).resolves.toBe(current);
  await expect(requestPermissionSetup('screen_recording')).resolves.toBe(afterSetup);
  expect(mocks.invokeFinite).toHaveBeenCalledWith('permission_status');
  expect(mocks.invoke).toHaveBeenCalledWith('request_permission_setup', {
    permission: 'screen_recording',
  });
});
