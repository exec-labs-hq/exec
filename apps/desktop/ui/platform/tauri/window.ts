import type { UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { openUrl } from '@tauri-apps/plugin-opener';
import { invokeFinite } from './client.js';
import { isBrowserPreview, mockCommand } from './runtime.js';

/** Open a trusted http(s) URL in the system browser. */
export const openExternalUrl = (url: string): Promise<void> =>
  isBrowserPreview
    ? (window.open(url, '_blank', 'noopener,noreferrer'), mockCommand('openUrl', { url }))
    : openUrl(url);

/** Show the auth window, which stays hidden until it knows it is needed. */
export const revealAuthWindow = (): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite<void>('reveal_auth_window');

/** Ask the shell to build the sign-in window if this launch skipped it, then show it. Console only. */
export const ensureAndRevealAuthWindow = (): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite<void>('ensure_and_reveal_auth_window');

/** Whether the current native window is in fullscreen. */
export const isWindowFullscreen = (): Promise<boolean> =>
  isBrowserPreview ? Promise.resolve(false) : getCurrentWindow().isFullscreen();

/** Current native focus, independent of whether an unfocused Console remains visible. */
export const isWindowFocused = (): Promise<boolean> =>
  isBrowserPreview ? Promise.resolve(document.hasFocus()) : invokeFinite<boolean>('plugin:window|is_focused', { label: getCurrentWindow().label });

/** Subscribe to window resize and return Tauri's lifecycle teardown function. */
export const onWindowResized = (handler: () => void): Promise<UnlistenFn> =>
  isBrowserPreview ? Promise.resolve(() => {}) : getCurrentWindow().onResized(() => handler());

let lastToggleMaximizeTime = 0;

/** Toggle maximized state at most once per 350 ms. */
export const toggleWindowMaximize = async (): Promise<void> => {
  const now = Date.now();
  if (now - lastToggleMaximizeTime < 350) return;
  lastToggleMaximizeTime = now;
  if (!isBrowserPreview) {
    try {
      await getCurrentWindow().toggleMaximize();
    } catch {
      // Ignore if window operation is not supported or refused
    }
  }
};

/** Start dragging the native window when the title bar receives a drag. */
export const startWindowDragging = async (): Promise<void> => {
  if (!isBrowserPreview) {
    try {
      await getCurrentWindow().startDragging();
    } catch {
      // Ignore if drag cannot start
    }
  }
};
