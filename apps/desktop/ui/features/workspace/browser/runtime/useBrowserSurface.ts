import { useCallback, useEffect, useRef, useState } from 'react';

import {
  browserBack,
  browserCreate,
  browserForward,
  browserMcpOpenAck,
  browserNavigate,
  browserReload,
  browserSetBounds,
  browserSetVisible,
  onBrowserState,
} from '../../../../platform/tauri/browser.js';
import {
  initialBrowserSurfaceState,
  type BrowserRect,
  type BrowserSurfaceState,
} from '../model/types.js';
import { useBrowserFreeze, type BrowserFreeze } from './useBrowserFreeze.js';

/** The commands the chrome drives, plus the live state it renders. */
export interface BrowserSurface {
  holeRef: React.RefObject<HTMLDivElement | null>;
  state: BrowserSurfaceState;
  navigate: (url: string) => void;
  back: () => void;
  forward: () => void;
  reload: () => void;
  freeze: BrowserFreeze;
}

/** Read a rounded logical rect from the placeholder hole the chrome renders. */
function rectOf(element: HTMLDivElement | null): BrowserRect | null {
  if (!element) return null;
  const bounds = element.getBoundingClientRect();
  return {
    x: Math.round(bounds.left),
    y: Math.round(bounds.top),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
  };
}

/**
 * Bind one native child webview to a React placeholder for the life of a
 * browser tab.
 *
 * The webview is an OS layer that must sit exactly over the hole the chrome
 * leaves for it. This hook owns three couplings and nothing else: it creates
 * the webview on mount and closes it on unmount, it keeps the webview's bounds
 * pinned to the hole as the pane resizes or scrolls, and it mirrors the live
 * navigation state the webview reports. Every native call is best-effort - a
 * dropped bounds update self-heals on the next frame, so a transient failure
 * never leaves the webview stranded.
 */
export function useBrowserSurface(
  label: string,
  initialUrl: string,
  openRequestId?: string,
): BrowserSurface {
  const holeRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<BrowserSurfaceState>(() => initialBrowserSurfaceState(initialUrl));
  // The page is a native layer above all web content; while a menu or dialog
  // covers it, the page area shows a still image of itself instead.
  const freeze = useBrowserFreeze(label, holeRef);

  // Create on mount, destroy on unmount. Keyed only by label: the same tab
  // keeps the same webview across re-renders, and a new tab gets a new one.
  useEffect(() => {
    const rawRect = rectOf(holeRef.current);
    const rect = (rawRect && rawRect.width > 0 && rawRect.height > 0)
      ? rawRect
      : { x: 300, y: 100, width: 800, height: 600 };
    void browserCreate(label, initialUrl, rect).then(() => {
      if (openRequestId) {
        void browserMcpOpenAck(openRequestId, label).catch(() => {});
      }
      void browserSetVisible(label, true).catch(() => {});
    }).catch((err) => {
      console.error('[browser] browserCreate failed:', err);
    });
    return () => {
      void browserSetVisible(label, false).catch(() => {});
    };
    // initialUrl is the seed for a brand-new webview; later addresses arrive via
    // navigate(), so re-running on url changes would wrongly recreate the tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [label]);

  // Acknowledge any incoming MCP open requests targeting this mounted tab.
  useEffect(() => {
    if (openRequestId) {
      void browserMcpOpenAck(openRequestId, label).catch(() => {});
      void browserSetVisible(label, true).catch(() => {});
    }
  }, [label, openRequestId]);

  // Keep the webview pinned to the hole. A single observer covers pane resize,
  // window resize, and split-handle drags; scroll is coalesced to a frame.
  useEffect(() => {
    const hole = holeRef.current;
    if (!hole) return;
    let frame = 0;
    const sync = (): void => {
      const rect = rectOf(hole);
      if (rect) void browserSetBounds(label, rect);
    };
    const schedule = (): void => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        sync();
      });
    };
    sync();
    const observer = new ResizeObserver(schedule);
    observer.observe(hole);
    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, { capture: true });
    };
  }, [label]);

  // Mirror live navigation state. Subscription may resolve after mount, so an
  // unmount before then is honoured by unlistening as soon as it arrives.
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void onBrowserState(label, setState).then((off) => {
      if (active) unlisten = off;
      else off();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [label]);

  const navigate = useCallback((url: string): void => {
    const trimmed = url.trim();
    if (!trimmed) return;
    setState((current) => ({ ...current, loading: true }));
    void browserNavigate(label, trimmed);
  }, [label]);

  const back = useCallback((): void => {
    void browserBack(label);
  }, [label]);

  const forward = useCallback((): void => {
    void browserForward(label);
  }, [label]);

  const reload = useCallback((): void => {
    void browserReload(label);
  }, [label]);

  return { holeRef, state, navigate, back, forward, reload, freeze };
}
