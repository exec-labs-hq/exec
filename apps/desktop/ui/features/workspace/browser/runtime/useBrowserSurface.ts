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
  /** Whether the tab has a page. A new tab has none: it shows the start page. */
  opened: boolean;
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
 *
 * A new tab (no address, no agent request) has no webview: it shows the start
 * page, and its webview is created at the first address it navigates to.
 */
export function useBrowserSurface(
  label: string,
  initialUrl: string,
  openRequestId?: string,
): BrowserSurface {
  const holeRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<BrowserSurfaceState>(() => initialBrowserSurfaceState(initialUrl));
  // The address the webview is created at; null while the tab has no page.
  const [openUrl, setOpenUrl] = useState<string | null>(
    () => ((initialUrl || openRequestId) ? initialUrl : null),
  );
  // An agent's request needs a page to drive, so it opens one right away.
  if (openRequestId && openUrl === null) setOpenUrl(initialUrl);
  const opened = openUrl !== null;
  // The page is a native layer above all web content; while a menu or dialog
  // covers it, the page area shows a still image of itself instead.
  const freeze = useBrowserFreeze(label, holeRef);

  // Create once the tab has a page, hide on unmount. Keyed by label: the same
  // tab keeps the same webview across re-renders, and a new tab gets a new one.
  useEffect(() => {
    if (openUrl === null) return;
    const rawRect = rectOf(holeRef.current);
    const rect = (rawRect && rawRect.width > 0 && rawRect.height > 0)
      ? rawRect
      : { x: 300, y: 100, width: 800, height: 600 };
    void browserCreate(label, openUrl, rect).then(() => {
      if (openRequestId) {
        void browserMcpOpenAck(openRequestId, label).catch(() => {});
      }
      void browserSetVisible(label, true).catch(() => {});
    }).catch((err) => {
      console.error('[browser] browserCreate failed:', err);
      // A first address that cannot open leaves the start page up to try again.
      if (!initialUrl && !openRequestId) {
        setOpenUrl(null);
        setState((current) => ({ ...current, loading: false }));
      }
    });
    return () => {
      void browserSetVisible(label, false).catch(() => {});
    };
    // openUrl is the seed for a brand-new webview; later addresses arrive via
    // navigate(), so re-running on url changes would wrongly recreate the tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [label, opened]);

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
    if (!hole || !opened) return;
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
  }, [label, opened]);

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
    if (opened) void browserNavigate(label, trimmed);
    else setOpenUrl(trimmed);
  }, [label, opened]);

  const back = useCallback((): void => {
    if (opened) void browserBack(label);
  }, [label, opened]);

  const forward = useCallback((): void => {
    if (opened) void browserForward(label);
  }, [label, opened]);

  const reload = useCallback((): void => {
    if (opened) void browserReload(label);
  }, [label, opened]);

  return { holeRef, state, navigate, back, forward, reload, freeze, opened };
}
