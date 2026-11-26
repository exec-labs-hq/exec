import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useVoiceDockMode, type VoiceDockMode } from '../useVoiceDockMode.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  preview: false,
  focused: vi.fn(async (): Promise<boolean> => false),
  listener: null as ((payload: { docked: boolean }) => void) | null,
  stop: vi.fn(),
  expand: vi.fn(),
  open: vi.fn(),
  listenFailed: false,
}));
vi.mock('../../../../platform/tauri/runtime.js', () => ({ get isBrowserPreview() { return native.preview; } }));
vi.mock('../../../../platform/tauri/window.js', () => ({ isWindowFocused: native.focused }));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: async (_event: string, handler: (payload: { docked: boolean }) => void) => {
    if (native.listenFailed) throw new Error('listener unavailable');
    native.listener = handler;
    return native.stop;
  },
}));

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let slot: HTMLDivElement;
let mode: VoiceDockMode;
function Probe({ live = true, covered = false, sidebarOpen = true }: { live?: boolean; covered?: boolean; sidebarOpen?: boolean }): null {
  mode = useVoiceDockMode({ live, overlayCovered: covered, sidebarOpen, onExpandSidebar: native.expand, onOpenConsole: native.open });
  return null;
}
const render = async (live = true, covered = false): Promise<void> => {
  await act(async () => { root.render(<Probe live={live} covered={covered} />); });
};

beforeEach(() => {
  vi.clearAllMocks();
  native.preview = false;
  native.focused.mockResolvedValue(false);
  native.listener = null;
  native.listenFailed = false;
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  slot = document.createElement('div');
  slot.id = 'sidebar-voice-dock';
  host = document.createElement('div');
  document.body.append(slot, host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  slot.remove(); host.remove(); vi.restoreAllMocks();
});

test('a visible native Console outside Exec keeps a hotkey-started call floating', async () => {
  await render();
  expect(mode.docked).toBe(false);
});

test('modifier key and DOM focus events cannot undo native focus loss', async () => {
  native.focused.mockResolvedValue(true);
  await render();
  expect(mode.docked).toBe(true);
  await act(async () => { native.listener?.({ docked: false }); });
  expect(mode.docked).toBe(false);
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
    window.dispatchEvent(new Event('focus'));
  });
  expect(mode.docked).toBe(false);
});

test('starting a later call refreshes native focus instead of reusing an idle snapshot', async () => {
  native.focused.mockResolvedValue(true);
  await render(false);
  native.focused.mockResolvedValue(false);
  await render(true);
  expect(mode.docked).toBe(false);
});

test('a failed focus subscription cannot reuse an earlier focused call snapshot', async () => {
  native.focused.mockResolvedValue(true);
  await render(false);
  native.listenFailed = true;
  await render();
  expect(mode.docked).toBe(false);
  await act(async () => { mode.handleOpenConsole(); });
  expect(mode.docked).toBe(false);
});

test('a newer native focus event wins over an older asynchronous snapshot', async () => {
  let resolve!: (focused: boolean) => void;
  native.focused.mockImplementationOnce(() => new Promise(answer => { resolve = answer; }));
  await render();
  await act(async () => { native.listener?.({ docked: false }); resolve(true); });
  expect(mode.docked).toBe(false);
});

test('spurious native DOM blur cannot remove the sidebar call from the focused Console', async () => {
  native.focused.mockResolvedValue(true);
  await render();
  await act(async () => { window.dispatchEvent(new Event('blur')); });
  expect(mode.docked).toBe(true);
});

test('making the native Console visible does not imply that it gained focus', async () => {
  let visible: DocumentVisibilityState = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible);
  native.focused.mockResolvedValue(true);
  await render();
  visible = 'hidden';
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(mode.docked).toBe(false);
  native.focused.mockResolvedValue(false);
  visible = 'visible';
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(mode.docked).toBe(false);
});

test('Open in Exec waits for native focus confirmation before hiding the floating pill', async () => {
  await render();
  await act(async () => { mode.handleOpenConsole(); });
  expect(native.open).toHaveBeenCalledOnce();
  expect(mode.docked).toBe(false);
  await act(async () => { native.listener?.({ docked: true }); });
  expect(mode.docked).toBe(true);
});

test('stopping a call ignores its old snapshot and an unmounted hook unsubscribes', async () => {
  let resolve!: (focused: boolean) => void;
  native.focused.mockImplementationOnce(() => new Promise(answer => { resolve = answer; }));
  await render();
  await render(false);
  await act(async () => { resolve(true); });
  native.focused.mockImplementationOnce(() => new Promise(() => {}));
  await render();
  expect(mode.docked).toBe(false);
  await act(async () => { root.unmount(); });
  expect(native.stop).toHaveBeenCalledTimes(3);
  root = createRoot(host);
});

test('a failed native focus read leaves the live call floating', async () => {
  native.focused.mockRejectedValueOnce(new Error('window unavailable'));
  await render();
  expect(mode.docked).toBe(false);
});

test('browser preview still uses DOM focus while native docking respects overlays', async () => {
  native.preview = true;
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  await render();
  expect(mode.docked).toBe(true);
  await act(async () => { window.dispatchEvent(new Event('blur')); });
  expect(mode.docked).toBe(false);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(mode.docked).toBe(true);
  await render(true, true);
  expect(mode.docked).toBe(false);
});
