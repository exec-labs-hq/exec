import { useCallback, useEffect, useRef, useState } from 'react';

import {
  browserBack,
  browserCreate,
  browserForward,
  browserNavigate,
  browserRelease,
  browserReload,
  browserSetBounds,
  browserSetVisible,
  onBrowserCloseRetry,
  onBrowserState,
} from '../../../../platform/tauri/browser.js';
import {
  initialBrowserSurfaceState,
  type BrowserRect,
  type BrowserSurfaceState,
} from '../model/types.js';
import { claimNativePage, isNativePageUnowned, ownsNativePage, relinquishNativePage } from './nativePageOwner.js';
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

/** The native command schedules its own bounded close retry after an error. */
function releaseNativePage(label: string): void {
  void browserRelease(label).catch((error: unknown) => {
    console.error('[browser] failed to release native page; native cleanup will retry:', error);
  });
}

/**
 * Bind one native child webview to a React placeholder for the life of a
 * browser tab.
 *
 * The webview is an OS layer that must sit exactly over the hole the chrome
 * leaves for it. This hook owns three couplings and nothing else: it creates
 * the webview on mount and releases it on unmount, it keeps the webview's bounds
 * pinned to the hole as the pane resizes or scrolls, and it mirrors the live
 * navigation state the webview reports. Every native call is best-effort - a
 * dropped bounds update self-heals on the next frame, so a transient failure
 * never leaves the webview stranded.
 *
 * A new tab (no address) has no webview: it shows the start page, and its
 * webview is created at the first address it navigates to. Agent pages stay
 * hidden after their pane unmounts while their bounded native tab lease lasts.
 */
export function useBrowserSurface(
  label: string,
  initialUrl: string,
  retainWhileAgentOwnsPage = false,
): BrowserSurface {
  const holeRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<BrowserSurfaceState>(() => initialBrowserSurfaceState(initialUrl));
  // The address the webview is created at; null while the tab has no page.
  const [openUrl, setOpenUrl] = useState<string | null>(() => initialUrl || null);
  const opened = openUrl !== null;
  const latestUrl = useRef(initialUrl);
  latestUrl.current = state.url || initialUrl;
  const resetMissingNativePage = useCallback((): void => {
    setOpenUrl(null);
    setState((current) => ({ ...current, loading: false }));
  }, []);
  const recreateNativePage = useCallback((): void => {
    const url = latestUrl.current.trim();
    if (!url) return;
    setState((current) => ({ ...current, loading: true }));
    setOpenUrl(url);
  }, []);
  // The page is a native layer above all web content; while a menu or dialog
  // covers it, the page area shows a still image of itself instead.
  const freeze = useBrowserFreeze(label, holeRef);

  // Read when the pane lets its page go, so a chat handing its tab to the
  // person changes what happens on unmount without recreating the page.
  const retainRef = useRef(retainWhileAgentOwnsPage);
  retainRef.current = retainWhileAgentOwnsPage;

  // A mounted pane owns its native page. Inactive workspace panes release it
  // and later restore their saved address. Agent pages remain hidden only while
  // their native owner holds one of its globally bounded leases. Pages are
  // keyed by label, so only the pane holding the latest claim may let one go.
  useEffect(() => {
    if (openUrl === null) return;
    const claim = claimNativePage(label);
    const letGo = (): void => {
      if (retainRef.current) void browserSetVisible(label, false).catch(() => {});
      else releaseNativePage(label);
    };
    const rawRect = rectOf(holeRef.current);
    const rect = (rawRect && rawRect.width > 0 && rawRect.height > 0)
      ? rawRect
      : { x: 300, y: 100, width: 800, height: 600 };
    void browserCreate(label, openUrl, rect).then(() => {
      if (ownsNativePage(label, claim)) {
        void browserSetVisible(label, true).catch(() => {});
      } else if (isNativePageUnowned(label)) {
        // Every pane left before this page existed; nobody will show it.
        letGo();
      }
    }).catch((err) => {
      if (!ownsNativePage(label, claim)) return;
      console.error('[browser] browserCreate failed:', err);
      resetMissingNativePage();
    });
    return () => {
      relinquishNativePage(label, claim, letGo);
    };
    // openUrl is the seed for a brand-new webview; later addresses arrive via
    // navigate(), so re-running on url changes would wrongly recreate the tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [label, opened, resetMissingNativePage]);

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

  // A profile reload first closes the old WebKit child. If its initial close
  // fails, native owns the bounded retry and tells this still-mounted surface
  // whether to recreate the page or leave its retry control available.
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void onBrowserCloseRetry((outcome) => {
      if (!active || outcome.label !== label || outcome.owner !== 'reload') return;
      if (outcome.state === 'retained') {
        recreateNativePage();
        console.error('[browser] native reload cleanup retries exhausted; reload remains available.');
        return;
      }
      if (outcome.state !== 'released') return;
      recreateNativePage();
    }).then((off) => {
      if (active) unlisten = off;
      else off();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [label, recreateNativePage]);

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
    if (!opened) {
      recreateNativePage();
      return;
    }
    void browserReload(label).catch((error: unknown) => {
      resetMissingNativePage();
      console.error('[browser] native reload cleanup will finish through bounded recovery:', error);
    });
  }, [label, opened, recreateNativePage, resetMissingNativePage]);

  return { holeRef, state, navigate, back, forward, reload, freeze, opened };
}
