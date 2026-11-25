import { useEffect } from 'react';

import { browserCreate, browserRelease, browserSetVisible } from '../../../../platform/tauri/browser.js';
import { rectOf, type NativePageRect } from '../../../../components/native-page/useNativePageBounds.js';
import { showErrorToast } from '../../../../components/toast.js';
import { claimNativePage, isNativePageUnowned, ownsNativePage, relinquishNativePage } from './nativePageOwner.js';
import {
  isTaskCreationRetired,
  noteTaskBrowserPage,
  releaseOrphanTaskPage,
  taskTeardownGeneration,
} from './taskPageRetention.js';
import { usableRect } from './usableRect.js';

/** The native command schedules its own bounded close retry after an error. */
function releaseNativePage(label: string): void {
  void browserRelease(label).catch((error: unknown) => {
    console.error('[browser] failed to release native page; native cleanup will retry:', error);
  });
}

interface NativeBrowserPageOptions {
  label: string;
  /** The address a brand-new webview is created at; null while the tab has no page. */
  openUrl: string | null;
  isVisible: boolean;
  holeRef: React.RefObject<HTMLDivElement | null>;
  /** Read when the pane lets its page go, so a handed-over agent tab changes what unmount does. */
  retainRef: React.RefObject<boolean>;
  /** Native could not create the page: the tab goes back to its start page. */
  onMissing: () => void;
  /**
   * A Personal Task page: hiding or unmounting only hides it, so it keeps its in-page state, until
   * the Task host releases it (`releaseTaskBrowserPages`). A missing page is never recreated.
   */
  task?: boolean;
}

/**
 * A mounted, visible pane owns its native page. Inactive workspace panes release it
 * and later restore their saved address. Agent pages remain hidden only while
 * their native owner holds one of its globally bounded leases. Pages are
 * keyed by label, so only the pane holding the latest claim may let one go.
 */
export function useNativeBrowserPage({
  label,
  openUrl,
  isVisible,
  holeRef,
  retainRef,
  onMissing,
  task = false,
}: NativeBrowserPageOptions): void {
  const opened = openUrl !== null;
  useEffect(() => {
    if (openUrl === null || !isVisible) return;
    const claim = claimNativePage(label);
    const letGo = (): void => {
      if (retainRef.current || task) void browserSetVisible(label, false).catch(() => {});
      else releaseNativePage(label);
    };
    const create = (rect: NativePageRect): void => {
      const startedAt = taskTeardownGeneration();
      const created = task
        ? browserCreate(label, openUrl, rect, { task: true })
        : browserCreate(label, openUrl, rect);
      void created.then(() => {
        if (task && isTaskCreationRetired(label, startedAt)) {
          // The Task host was released while this page was being created. Release the page native
          // just made, unless a newer pane has since claimed the label and now owns it.
          if (isNativePageUnowned(label) || ownsNativePage(label, claim)) releaseOrphanTaskPage(label);
          return;
        }
        if (task) noteTaskBrowserPage(label);
        if (ownsNativePage(label, claim)) {
          void browserSetVisible(label, true).catch(() => {});
        } else if (isNativePageUnowned(label)) {
          // Every pane left before this page existed; nobody will show it.
          letGo();
        }
      }).catch((err) => {
        if (!ownsNativePage(label, claim)) return;
        console.error('[browser] browserCreate failed:', err);
        onMissing();
        showErrorToast("Couldn't open browser page. Try again.", 'browser:create');
      });
    };
    const hole = holeRef.current;
    const rect = usableRect(rectOf(hole));
    let observer: ResizeObserver | undefined;
    if (rect) {
      create(rect);
    } else if (hole && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        const next = usableRect(rectOf(hole));
        if (!next) return;
        observer?.disconnect();
        create(next);
      });
      observer.observe(hole);
    }
    return () => {
      observer?.disconnect();
      relinquishNativePage(label, claim, letGo);
    };
    // openUrl is the seed for a brand-new webview; later addresses arrive via
    // navigate(), so re-running on url changes would wrongly recreate the tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [label, opened, isVisible, onMissing, task]);
}
