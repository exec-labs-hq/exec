import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { on } from '../../../platform/tauri/events.js';
import { isBrowserPreview } from '../../../platform/tauri/runtime.js';
import { isWindowFocused } from '../../../platform/tauri/window.js';

const DOCK_SLOT_ID = 'sidebar-voice-dock';

export interface VoiceDockModeInput {
  live: boolean;
  sidebarOpen: boolean;
  overlayCovered: boolean;
  onExpandSidebar?: () => void;
  onOpenConsole: () => void;
}

export interface VoiceDockMode {
  docked: boolean;
  /** True when the Console window itself is focused and uncovered, so inline Console notices are visible. */
  consoleVisible: boolean;
  portalTarget: HTMLElement | null;
  handleOpenConsole: () => void;
}

function isWindowVisible(): boolean {
  if (typeof document === 'undefined') return false;
  return document.visibilityState !== 'hidden';
}

function findDockSlot(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  return document.getElementById(DOCK_SLOT_ID);
}

/**
 * Decides whether the live voice call sits in the Console's left sidebar or floats in the companion
 * window. When the Console window is focused, uncovered by a full-screen overlay, and the sidebar
 * slot is mounted, the call docks into the sidebar; otherwise the floating pill takes over.
 */
export function useVoiceDockMode({
  live,
  sidebarOpen,
  overlayCovered,
  onExpandSidebar,
  onOpenConsole,
}: VoiceDockModeInput): VoiceDockMode {
  const [focused, setFocused] = useState(() => isBrowserPreview && isWindowVisible() && document.hasFocus());
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(findDockSlot);
  const wasLiveRef = useRef(false);
  const onExpandRef = useRef(onExpandSidebar);
  const refreshNativeFocus = useRef<(() => void) | null>(null);
  onExpandRef.current = onExpandSidebar;

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    let active = true;
    let unlistenDock: (() => void) | undefined;
    let revision = 0;
    let listening = false;

    const refresh = (): void => {
      if (!listening) { setFocused(false); return; }
      const mine = ++revision;
      void isWindowFocused().then((next) => {
        if (active && revision === mine) setFocused(next && isWindowVisible());
      }).catch(() => {
        if (active && revision === mine) setFocused(false);
      });
    };
    refreshNativeFocus.current = refresh;

    const markFocused = (): void => {
      // Native key/focus events can come from the global hotkey while another app is active.
      if (isBrowserPreview && isWindowVisible()) setFocused(true);
    };
    const onBlur = (): void => {
      // In native Tauri, macOS WKWebView fires spurious DOM window blur events when pressing the
      // Fn hotkey or dragging the title bar; authoritative NSWindow focus comes from `dock:changed`.
      if (isBrowserPreview) {
        setFocused(false);
      }
    };
    const onVisibilityChange = (): void => {
      if (!isWindowVisible()) { revision += 1; setFocused(false); }
      else if (isBrowserPreview) setFocused(document.hasFocus());
      else refresh();
    };

    window.addEventListener('focus', markFocused);
    window.addEventListener('pointerdown', markFocused, { passive: true });
    window.addEventListener('keydown', markFocused, { passive: true });
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);

    void on('dock:changed', ({ docked }) => {
      revision += 1;
      if (active) setFocused(docked && isWindowVisible());
    })
      .then((stop) => {
        if (active) {
          unlistenDock = stop;
          listening = true;
          // Subscribe first, then read: a focus change that preceded this hook must not be missed.
          if (!isBrowserPreview) refresh();
        }
        else stop();
      })
      .catch(() => { if (active) setFocused(false); });

    return () => {
      active = false;
      if (refreshNativeFocus.current === refresh) refreshNativeFocus.current = null;
      unlistenDock?.();
      window.removeEventListener('focus', markFocused);
      window.removeEventListener('pointerdown', markFocused);
      window.removeEventListener('keydown', markFocused);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [live]);

  const resolvedTarget = portalTarget !== null && portalTarget.isConnected ? portalTarget : findDockSlot();

  useLayoutEffect(() => {
    const slot = findDockSlot();
    setPortalTarget(slot);
    const justStarted = live && !wasLiveRef.current;
    wasLiveRef.current = live;
    if (justStarted && slot !== null) {
      onExpandRef.current?.();
    }
  }, [live, sidebarOpen, overlayCovered, focused]);

  const handleOpenConsole = useCallback((): void => {
    if (isBrowserPreview) setFocused(true);
    onExpandRef.current?.();
    onOpenConsole();
    if (!isBrowserPreview) refreshNativeFocus.current?.();
  }, [onOpenConsole]);

  const consoleVisible = focused && !overlayCovered;
  const docked = live && consoleVisible && resolvedTarget !== null;

  return {
    docked,
    consoleVisible,
    portalTarget: resolvedTarget,
    handleOpenConsole,
  };
}
