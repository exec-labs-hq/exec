import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invokeFinite: vi.fn(),
  listen: vi.fn(),
}));

vi.mock('../../tauri/client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }));

import { isOssMode, parseOssModeFlag, setOssModeForTests } from '../oss-mode.js';
import {
  onOssOpenSettings,
  onOssProvidersChanged,
  openOssGeneralSettings,
  ossMaskedHint,
  ossProvidersGet,
  ossProvidersSave,
  resetOssProvidersPreviewForTests,
  syncOssSession,
  type OssProvidersStatus,
} from '../oss-providers.js';
import { useOssProviders, type UseOssProvidersResult } from '../useOssProviders.js';

let host: HTMLDivElement;
let root: Root;

const INITIAL_STATUS: OssProvidersStatus = {
  ossMode: true,
  gemini: { configured: true, maskedHint: '••••7f9a', source: 'env' },
  openrouter: { configured: false, maskedHint: null, source: 'none' },
};

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  setOssModeForTests(null);
  resetOssProvidersPreviewForTests();
  mocks.invokeFinite.mockReset();
  mocks.listen.mockReset();
  mocks.listen.mockResolvedValue(() => undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  setOssModeForTests(null);
  vi.unstubAllEnvs();
});

test('parseOssModeFlag and isOssMode accept only trimmed 1 or true', () => {
  expect(parseOssModeFlag('1')).toBe(true);
  expect(parseOssModeFlag(' TRUE ')).toBe(true);
  expect(parseOssModeFlag('0')).toBe(false);
  expect(parseOssModeFlag('false')).toBe(false);
  expect(parseOssModeFlag('')).toBe(false);
  expect(parseOssModeFlag(undefined)).toBe(false);

  expect(isOssMode()).toBe(false);
  vi.stubEnv('VITE_EXEC_OSS_MODE', 'true');
  expect(isOssMode()).toBe(true);
  vi.stubEnv('VITE_EXEC_OSS_MODE', '0');
  expect(isOssMode()).toBe(false);
  setOssModeForTests(true);
  expect(isOssMode()).toBe(true);
});

test('useOssProviders performs zero IPC calls when OSS mode is disabled', async () => {
  let current: UseOssProvidersResult | null = null;
  function Probe(): null {
    current = useOssProviders();
    return null;
  }

  await act(async () => {
    root.render(<Probe />);
  });

  expect(current).toMatchObject({ status: null, loading: false, saving: false, error: null });
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
  expect(mocks.listen).not.toHaveBeenCalled();
});

test('useOssProviders loads, saves, syncs same-window listeners, and surfaces invalid_api_key cleanly', async () => {
  setOssModeForTests(true);
  let tauriChangedListener: ((event: { payload: OssProvidersStatus }) => void) | undefined;
  const unlistenProviders = vi.fn();
  mocks.listen.mockImplementation((event: string, cb: (event: { payload: OssProvidersStatus }) => void) => {
    if (event === 'oss:providers_changed') tauriChangedListener = cb;
    return Promise.resolve(unlistenProviders);
  });
  mocks.invokeFinite.mockImplementation(async (command: string) => {
    if (command === 'oss_providers_get') return INITIAL_STATUS;
    if (command === 'oss_providers_save') {
      return {
        ossMode: true,
        gemini: { configured: true, maskedHint: '••••abcd', source: 'saved' },
        openrouter: { configured: true, maskedHint: '••••9911', source: 'saved' },
      } satisfies OssProvidersStatus;
    }
    throw new Error(`unexpected command ${command}`);
  });

  let first: UseOssProvidersResult | null = null;
  let second: UseOssProvidersResult | null = null;
  function DualProbe(): null {
    first = useOssProviders();
    second = useOssProviders();
    return null;
  }

  await act(async () => {
    root.render(<DualProbe />);
  });

  expect(first!.status).toEqual(INITIAL_STATUS);
  expect(second!.status).toEqual(INITIAL_STATUS);

  await act(async () => {
    await first!.save({ geminiApiKey: 'AIzaSyTestabcd', openrouterApiKey: 'sk-or-test9911' });
  });

  expect(mocks.invokeFinite).toHaveBeenCalledWith('oss_providers_save', {
    patch: { geminiApiKey: 'AIzaSyTestabcd', openrouterApiKey: 'sk-or-test9911' },
  });
  expect(first!.status?.gemini.maskedHint).toBe('••••abcd');
  expect(second!.status?.openrouter.maskedHint).toBe('••••9911');

  const clearedStatus: OssProvidersStatus = {
    ossMode: true,
    gemini: { configured: false, maskedHint: null, source: 'none' },
    openrouter: { configured: true, maskedHint: '••••9911', source: 'saved' },
  };
  await act(async () => {
    tauriChangedListener?.({ payload: clearedStatus });
  });
  expect(first!.status).toEqual(clearedStatus);

  mocks.invokeFinite.mockRejectedValueOnce({
    code: 'invalid_api_key',
    message: 'Exec ran into a problem. Try again.',
    retryable: false,
  });
  await act(async () => {
    const res = await first!.save({ geminiApiKey: 'bad\nkey' });
    expect(res).toBeNull();
  });
  expect(first!.error).toContain('512 bytes');

  await act(async () => root.unmount());
  expect(unlistenProviders).toHaveBeenCalled();
});

test('late save, get, and event snapshots cannot replace a newer provider revision', async () => {
  setOssModeForTests(true);
  const pendingGet = Promise.withResolvers<OssProvidersStatus>();
  const pendingSave = Promise.withResolvers<OssProvidersStatus>();
  const newest: OssProvidersStatus = {
    ...INITIAL_STATUS,
    revision: 3,
    gemini: { configured: false, maskedHint: null, source: 'none' },
  };
  let publish: ((event: { payload: OssProvidersStatus }) => void) | undefined;
  mocks.listen.mockImplementation((_event, handler) => { publish = handler; return Promise.resolve(() => undefined); });
  mocks.invokeFinite.mockImplementation((command) => command === 'oss_providers_get' ? pendingGet.promise : pendingSave.promise);
  const observer = vi.fn();
  const unsubscribe = await onOssProvidersChanged(observer);
  let current: UseOssProvidersResult | null = null;
  function Probe(): null {
    current = useOssProviders();
    return null;
  }
  await act(async () => root.render(<Probe />));

  let save!: Promise<OssProvidersStatus | null>;
  await act(async () => { save = current!.save({ geminiApiKey: 'test-key' }); });
  await act(async () => { publish?.({ payload: newest }); });
  await act(async () => {
    pendingSave.resolve({ ...INITIAL_STATUS, revision: 2 });
    expect(await save).toEqual(newest);
    pendingGet.resolve({ ...INITIAL_STATUS, revision: 1 });
    publish?.({ payload: { ...INITIAL_STATUS, revision: 2 } });
    publish?.({ payload: INITIAL_STATUS });
  });
  expect(observer).toHaveBeenCalledExactlyOnceWith(newest);
  expect(current).toMatchObject({ status: newest, loading: false, saving: false, error: null });
  await expect(ossProvidersGet()).resolves.toEqual(newest);
  unsubscribe();
});

test('a failed key save does not strand an earlier status load', async () => {
  setOssModeForTests(true);
  const pendingGet = Promise.withResolvers<OssProvidersStatus>();
  mocks.invokeFinite.mockImplementationOnce(() => pendingGet.promise);
  mocks.invokeFinite.mockRejectedValueOnce({ code: 'invalid_api_key' });
  let current: UseOssProvidersResult | null = null;
  function Probe(): null {
    current = useOssProviders();
    return null;
  }
  await act(async () => root.render(<Probe />));
  await act(async () => { await current!.save({ geminiApiKey: 'invalid-key' }); });
  await act(async () => { pendingGet.resolve(INITIAL_STATUS); });
  expect(current).toMatchObject({ status: INITIAL_STATUS, loading: false, saving: false });
  expect(current!.error).toContain('API key');
});

test('syncOssSession and onOssOpenSettings wire to exact Tauri contracts and support browser preview', async () => {
  mocks.invokeFinite.mockResolvedValueOnce({ authEpoch: 3, becameSignedIn: true });
  await expect(syncOssSession()).resolves.toEqual({ authEpoch: 3, becameSignedIn: true });
  expect(mocks.invokeFinite).toHaveBeenCalledWith('sync_oss_session');

  let openSettingsCb: ((event: { payload: { section?: string } }) => void) | undefined;
  mocks.listen.mockImplementationOnce((_event, cb) => {
    openSettingsCb = cb;
    return Promise.resolve(() => undefined);
  });
  const onOpen = vi.fn();
  const unlisten = await onOssOpenSettings(onOpen);
  openSettingsCb?.({ payload: { section: 'general' } });
  expect(onOpen).toHaveBeenCalledWith({ section: 'general' });
  unlisten();

  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  setOssModeForTests(true);
  const saved = await ossProvidersSave({ geminiApiKey: 'AIzaPreviewKey12345678' });
  expect(saved.gemini).toEqual({ configured: true, maskedHint: '****5678', source: 'saved' });
  await expect(ossProvidersGet()).resolves.toEqual(saved);
  await expect(syncOssSession()).resolves.toEqual({ authEpoch: 1, becameSignedIn: true });
});

test('ossMaskedHint mirrors the native rule: fully masked below 16 characters, last four from 16', () => {
  for (const short of ['', 'a', 'short', '12345678', '123456789012345']) {
    expect(ossMaskedHint(short)).toBe('********');
  }
  expect(ossMaskedHint('1234567890123456')).toBe('****3456');
  expect(ossMaskedHint('  AIzaPreviewKey12345678  ')).toBe('****5678');
});

test('a failed open-settings subscription does not leave its handler registered', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.listen.mockImplementationOnce(() => Promise.reject(new Error('listen failed')));
  const handler = vi.fn();
  await expect(onOssOpenSettings(handler)).rejects.toThrow('listen failed');
  openOssGeneralSettings();
  expect(handler).not.toHaveBeenCalled();
});
