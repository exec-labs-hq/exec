import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getCurrentWindow: vi.fn(),
  openUrl: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: mocks.getCurrentWindow }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: mocks.openUrl }));
vi.mock('../client.js', () => ({ invokeFinite: mocks.invoke }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview retains system-browser behavior and inert window calls', async () => {
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const api = await import('../window.js');

  await api.openExternalUrl('https://exec.example/docs');
  await expect(api.isWindowFullscreen()).resolves.toBe(false);
  await expect(api.isWindowFocused()).resolves.toBe(document.hasFocus());
  const unlisten = await api.onWindowResized(vi.fn());
  await api.toggleWindowMaximize();
  await api.startWindowDragging();

  expect(open).toHaveBeenCalledWith('https://exec.example/docs', '_blank', 'noopener,noreferrer');
  expect(debug).toHaveBeenCalledWith('[ui-dev] command skipped in browser preview', { command: 'openUrl' });
  expect(unlisten).toBeTypeOf('function');
  expect(mocks.openUrl).not.toHaveBeenCalled();
  expect(mocks.getCurrentWindow).not.toHaveBeenCalled();
});

test('native focus reads use the bounded current-window command rather than document visibility', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.getCurrentWindow.mockReturnValue({ label: 'console' });
  mocks.invoke.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const api = await import('../window.js');
  await expect(api.isWindowFocused()).resolves.toBe(false);
  await expect(api.isWindowFocused()).resolves.toBe(true);
  expect(mocks.invoke.mock.calls).toEqual([
    ['plugin:window|is_focused', { label: 'console' }], ['plugin:window|is_focused', { label: 'console' }],
  ]);
});

test('native window calls preserve teardown, debounce, and swallowed operation errors', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const unlisten = vi.fn();
  const native = {
    isFullscreen: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
    onResized: vi.fn<(handler: () => void) => Promise<() => void>>().mockResolvedValue(unlisten),
    toggleMaximize: vi.fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue(undefined),
    startDragging: vi.fn<() => Promise<void>>().mockRejectedValue(new Error('unavailable')),
  };
  mocks.getCurrentWindow.mockReturnValue(native);
  mocks.openUrl.mockResolvedValue(undefined);
  vi.spyOn(Date, 'now')
    .mockReturnValueOnce(1_000)
    .mockReturnValueOnce(1_100)
    .mockReturnValueOnce(1_350);
  const api = await import('../window.js');
  const handler = vi.fn();

  await api.openExternalUrl('https://exec.example/docs');
  await expect(api.isWindowFullscreen()).resolves.toBe(true);
  await expect(api.onWindowResized(handler)).resolves.toBe(unlisten);
  native.onResized.mock.calls[0]?.[0]();
  await expect(api.toggleWindowMaximize()).resolves.toBeUndefined();
  await expect(api.toggleWindowMaximize()).resolves.toBeUndefined();
  await expect(api.toggleWindowMaximize()).resolves.toBeUndefined();
  await expect(api.startWindowDragging()).resolves.toBeUndefined();

  expect(mocks.openUrl).toHaveBeenCalledWith('https://exec.example/docs');
  expect(handler).toHaveBeenCalledOnce();
  expect(native.toggleMaximize).toHaveBeenCalledTimes(2);
  expect(native.startDragging).toHaveBeenCalledOnce();
});
