import { useCallback, useEffect, useRef, useState } from 'react';
import { rectOf, useNativePageBounds } from '../../../components/native-page/useNativePageBounds.js';
import {
  useNativePageFreeze,
  type NativePageFreeze,
  type NativePageFreezeOps,
} from '../../../components/native-page/useNativePageFreeze.js';
import {
  artifactPageLoad,
  artifactPageOpen,
  artifactPagePrint,
  artifactPageRelease,
  artifactPageReload,
  artifactPageSetBounds,
  artifactPageSetFrozen,
  artifactPageSnapshot,
  artifactPagesSetTheme,
} from '../../../platform/tauri/artifacts.js';
import { on } from '../../../platform/tauri/events.js';

const PAGE_FREEZE: NativePageFreezeOps = { snapshot: artifactPageSnapshot, setFrozen: artifactPageSetFrozen };
/** Where a page starts when its hole has no size yet; the bounds sync moves it at once. */
const FALLBACK_RECT = { x: 300, y: 100, width: 800, height: 600 };
const LOAD_FAILURE = 'Could not show this version. Try Refresh.';

interface Options {
  /** The artifact a page shows. A page shows one artifact for its whole life. */
  artifactId: string | null;
  /** The view to show, from `artifactProjectOpen`; null while no page should exist. */
  token: string | null;
  /** Changes whenever the view's content does, so the page loads it again. */
  revision: string;
  theme: 'light' | 'dark';
  /** Opens a web link the person followed in the page. */
  onOpenLink?: (url: string) => void;
  notify: (message: string, autoClear?: boolean) => void;
  clearNotice?: (message: string) => void;
}

export interface ArtifactPage {
  holeRef: React.RefObject<HTMLDivElement | null>;
  freeze: NativePageFreeze;
  print: () => void;
  reload: (isCurrent: () => boolean) => void;
}

/**
 * Bind one native artifact page to the placeholder hole an `ArtifactPage` renders.
 *
 * The page is created when there is a view to show and released when there is not, or when
 * the view goes away. Another view of the same artifact (a new or restored version) is loaded
 * into the same page, which keeps the page's web storage and avoids a flash. The page follows
 * the hole's bounds, steps aside under app menus, and follows the Console theme live.
 */
export function useArtifactPage({ artifactId, token, revision, theme, onOpenLink, notify, clearNotice }: Options): ArtifactPage {
  const holeRef = useRef<HTMLDivElement>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [openAttempt, setOpenAttempt] = useState(0);
  const generation = useRef(0);
  const latest = useRef({ token, revision, onOpenLink, notify, clearNotice });
  latest.current = { token, revision, onOpenLink, notify, clearNotice };
  // The last requested view, so a re-render with the same view loads nothing.
  const shown = useRef<{ token: string; revision: string } | null>(null);
  const loadFailed = useRef(false);
  const hasView = token !== null;

  // Declared first, so a new page is already served in the current theme.
  useEffect(() => {
    void artifactPagesSetTheme(theme).catch(() => {});
  }, [theme]);

  useEffect(() => {
    generation.current += 1;
    loadFailed.current = false;
    const view = latest.current;
    if (!artifactId || view.token === null) return;
    const viewToken = view.token;
    let live = true;
    let opened: string | null = null;
    const measured = rectOf(holeRef.current);
    const rect = measured && measured.width > 0 && measured.height > 0 ? measured : FALLBACK_RECT;
    void artifactPageOpen(viewToken, rect).then(
      (pageLabel) => {
        // Unmounted or changed while opening: nobody will show this page.
        if (!live) {
          void artifactPageRelease(pageLabel).catch(() => {});
          return;
        }
        opened = pageLabel;
        shown.current = { token: viewToken, revision: view.revision };
        setLabel(pageLabel);
        latest.current.clearNotice?.(LOAD_FAILURE);
      },
      () => {
        if (live) latest.current.notify('Could not show this artifact. Try Refresh.');
      },
    );
    return () => {
      generation.current += 1;
      live = false;
      shown.current = null;
      setLabel(null);
      if (opened) void artifactPageRelease(opened).catch(() => {});
    };
  }, [artifactId, hasView, openAttempt]);

  useEffect(() => {
    if (!label || token === null) return;
    const current = shown.current;
    if (current && current.token === token && current.revision === revision) return;
    shown.current = { token, revision };
    let live = true;
    void artifactPageLoad(label, token).then(
      () => {
        if (!live) return;
        loadFailed.current = false;
        latest.current.clearNotice?.(LOAD_FAILURE);
      },
      () => {
        if (!live) return;
        loadFailed.current = true;
        latest.current.notify(LOAD_FAILURE);
      },
    );
    return () => { live = false; };
  }, [label, token, revision]);

  useNativePageBounds(holeRef, label ?? '', label !== null, artifactPageSetBounds);
  const freeze = useNativePageFreeze(label ?? '', holeRef, label !== null, PAGE_FREEZE);

  useEffect(() => {
    if (!label) return;
    let active = true;
    const stops: Array<() => void> = [];
    const keep = (stop: () => void): void => {
      if (active) stops.push(stop);
      else stop();
    };
    void on('artifact://open-link', (payload) => {
      if (payload.label === label) latest.current.onOpenLink?.(payload.url);
    }).then(keep);
    void on('artifact://download', (payload) => {
      if (payload.label !== label) return;
      latest.current.notify(
        payload.ok ? `Saved ${payload.fileName} to Downloads.` : `Could not download ${payload.fileName}.`,
        payload.ok,
      );
    }).then(keep);
    return () => {
      active = false;
      stops.forEach((stop) => stop());
    };
  }, [label]);

  const print = useCallback(() => {
    if (!label) return;
    void artifactPagePrint(label).catch(() => latest.current.notify('Could not print this artifact.'));
  }, [label]);
  const reload = useCallback((isCurrent: () => boolean) => {
    const started = generation.current;
    const active = () => started === generation.current && isCurrent();
    if (!active()) return;
    // Reload keeps the current URL; a failed version navigation needs its entry opened anew.
    if (label && !loadFailed.current) {
      void artifactPageReload(label).catch(() => {
        // Missing native pages currently share the generic command error. An explicit
        // Refresh gets one new page, authorized by the snapshot it just loaded.
        if (active()) setOpenAttempt((attempt) => attempt + 1);
      });
    } else setOpenAttempt((attempt) => attempt + 1);
  }, [label]);

  return { holeRef, freeze, print, reload };
}
