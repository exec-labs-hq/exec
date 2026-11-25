import { useCallback, useEffect, useRef, useState } from 'react';

import {
  browserBack,
  browserForward,
  browserNavigate,
  browserReload,
  onBrowserCloseRetry,
  onBrowserState,
} from '../../../../platform/tauri/browser.js';
import { useNativePageBounds } from '../../../../components/native-page/useNativePageBounds.js';
import { showErrorToast } from '../../../../components/toast.js';
import { initialBrowserSurfaceState, type BrowserSurfaceState } from '../model/types.js';
import { useNativeBrowserPage } from './useNativeBrowserPage.js';
import { setUsableBounds } from './usableRect.js';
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
  /** A Task page that closed natively. It is not recreated: the Task resource must be opened again. */
  unavailable: boolean;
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
 *
 * `isVisible` is false while the panel holding this tab is hidden. A hidden
 * pane never creates or shows a native page, and one that turns hidden lets
 * its page go exactly as an unmounting pane does. A page is also never created
 * until its hole has real bounds, so a collapsed panel cannot flash a guess.
 */
export function useBrowserSurface(
  label: string,
  initialUrl: string,
  retainWhileAgentOwnsPage = false,
  isVisible = true,
  taskPage = false,
): BrowserSurface {
  const holeRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<BrowserSurfaceState>(() => initialBrowserSurfaceState(initialUrl));
  // The address the webview is created at; null while the tab has no page.
  const [openUrl, setOpenUrl] = useState<string | null>(() => initialUrl || null);
  const opened = openUrl !== null;
  const latestUrl = useRef(initialUrl);
  latestUrl.current = state.url || initialUrl;
  const [unavailable, setUnavailable] = useState(false);
  const resetMissingNativePage = useCallback((): void => {
    // A closed Task page stays closed. Its saved address is reopened from the Task's resources.
    if (taskPage) setUnavailable(true);
    setOpenUrl(null);
    setState((current) => ({ ...current, loading: false }));
  }, [taskPage]);
  const recreateNativePage = useCallback((): void => {
    if (taskPage && unavailable) return;
    const url = latestUrl.current.trim();
    if (!url) return;
    setState((current) => ({ ...current, loading: true }));
    setOpenUrl(url);
  }, [taskPage, unavailable]);

  // Read when the pane lets its page go, so a chat handing its tab to the
  // person changes what happens on unmount without recreating the page.
  const retainRef = useRef(retainWhileAgentOwnsPage);
  retainRef.current = retainWhileAgentOwnsPage;

  useNativeBrowserPage({ label, openUrl, isVisible, holeRef, retainRef, onMissing: resetMissingNativePage, task: taskPage });

  // The page is a native layer above all web content; while a menu or dialog
  // covers it, the page area shows a still image of itself instead.
  const freeze = useBrowserFreeze(label, holeRef, opened && isVisible);

  // Keep the webview pinned to the hole.
  useNativePageBounds(holeRef, label, opened && isVisible, setUsableBounds);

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
    if (!trimmed || unavailable) return;
    setState((current) => ({ ...current, loading: true }));
    if (opened) {
      void browserNavigate(label, trimmed).catch(() => {
        setState((current) => ({ ...current, loading: false }));
        showErrorToast("Couldn't open that address. Check the URL and try again.", 'browser:navigate');
      });
    } else {
      setOpenUrl(trimmed);
    }
  }, [label, opened, unavailable]);

  const back = useCallback((): void => {
    if (!opened) return;
    void browserBack(label).catch(() => {
      showErrorToast("Couldn't go back. Try again.", 'browser:back');
    });
  }, [label, opened]);

  const forward = useCallback((): void => {
    if (!opened) return;
    void browserForward(label).catch(() => {
      showErrorToast("Couldn't go forward. Try again.", 'browser:forward');
    });
  }, [label, opened]);

  const reload = useCallback((): void => {
    if (!opened) {
      recreateNativePage();
      return;
    }
    void browserReload(label).catch((error: unknown) => {
      resetMissingNativePage();
      console.error('[browser] native reload cleanup will finish through bounded recovery:', error);
      showErrorToast("Couldn't reload the page. Try again.", 'browser:reload');
    });
  }, [label, opened, recreateNativePage, resetMissingNativePage]);

  return { holeRef, state, navigate, back, forward, reload, freeze, opened, unavailable };
}
