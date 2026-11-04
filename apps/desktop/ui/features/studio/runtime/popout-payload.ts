import { deserializeCanvasTab, updateCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { CanvasTabChange } from '../model/contracts.js';

/** What a canvas window needs to admit its project on its own. */
export interface CanvasPopoutPayload {
  tab: CanvasWorkspaceTab;
  accountKey: string;
}

/** The tab's durable identity only; window-local state such as `detached` never travels. */
export function encodePopoutPayload(tab: CanvasWorkspaceTab, accountKey: string): string {
  const { id, kind, title, projectId, slug, threadId, pageId, draft, readOnly } = tab;
  return JSON.stringify({
    accountKey,
    tab: { id, kind, title, projectId, slug, threadId, pageId, ...(draft ? { draft } : {}), ...(readOnly ? { readOnly } : {}) },
  });
}

/** Null for anything that is not a complete payload; the window then falls back to the console face. */
export function parsePopoutPayload(raw: string | null): CanvasPopoutPayload | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    const { accountKey, tab: rawTab } = value as Record<string, unknown>;
    const tab = deserializeCanvasTab(rawTab);
    return tab && typeof accountKey === 'string' && accountKey ? { tab, accountKey } : null;
  } catch {
    return null;
  }
}

/** The tab as the window sees it after a rename, save or page change. */
export function applyTabChange(tab: CanvasWorkspaceTab, change: Omit<CanvasTabChange, 'tabId'>): CanvasWorkspaceTab {
  const next = updateCanvasTab({ tabs: [tab], activeId: tab.id }, tab.id, change).tabs[0];
  return next?.kind === 'canvas' ? next : tab;
}
