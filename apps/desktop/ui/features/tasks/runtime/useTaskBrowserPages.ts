import { useLayoutEffect, useRef } from 'react';
import { releaseTaskBrowserPages } from '../../workspace/browser/public.js';
import type { PanelEntry } from '../model/resource-panel-types.js';

/** Hide and tab selection retain pages. Only removing their entry or their owning Task releases them. */
export function useTaskBrowserPages(entries: readonly PanelEntry[]): void {
  const previous = useRef<Set<string>>(new Set());
  useLayoutEffect(() => {
    const current = new Set(entries.flatMap((entry) => entry.tab?.kind === 'browser' ? [entry.tab.webviewLabel] : []));
    const removed = [...previous.current].filter((label) => !current.has(label));
    if (removed.length) releaseTaskBrowserPages(removed);
    previous.current = current;
  }, [entries]);
  useLayoutEffect(() => () => { releaseTaskBrowserPages([...previous.current]); previous.current.clear(); }, []);
}
