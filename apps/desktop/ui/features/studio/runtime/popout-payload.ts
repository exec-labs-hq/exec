import { deserializeCanvasTab, isEditorSurface, updateCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { CanvasTabChange } from '../model/contracts.js';

const PROJECT_ID_RE = /^cp_[0-9a-f-]{8,60}$/i;

/** What a canvas window needs to admit its project on its own. */
export interface CanvasPopoutPayload {
  tab: CanvasWorkspaceTab;
  accountKey: string;
}

/** What a read-only video player pop-out window needs to open its replica and sync playhead. */
export interface PlayerPopoutPayload {
  readonly projectId: string;
  readonly view: 'player';
  readonly accountKey: string;
  readonly threadId: string;
  readonly slug: string;
  readonly title: string;
  readonly draft?: boolean;
}

export function playerPopoutTabId(projectId: string): string {
  return `player:${projectId}`;
}

export function playerPopoutWindowLabel(projectId: string): string {
  return `canvas-popout-${playerPopoutTabId(projectId)}`;
}

/** The tab's durable identity only; window-local state such as `detached` never travels. */
export function encodePopoutPayload(tab: CanvasWorkspaceTab, accountKey: string): string {
  const { id, kind, title, projectId, slug, threadId, pageId, draft, readOnly } = tab;
  return JSON.stringify({
    accountKey,
    tab: { id, kind, title, projectId, slug, threadId, pageId, ...(draft ? { draft } : {}), ...(readOnly ? { readOnly } : {}) },
  });
}

export function encodePlayerPopoutPayload(payload: PlayerPopoutPayload): string {
  const { projectId, accountKey, threadId, slug, title, draft } = payload;
  return JSON.stringify({
    projectId,
    view: 'player',
    accountKey,
    threadId,
    slug,
    title,
    ...(draft ? { draft: true } : {}),
  });
}

/** Null for anything that is not a complete canvas payload; the window then falls back to the console face. */
export function parsePopoutPayload(raw: string | null): CanvasPopoutPayload | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    const { accountKey, tab: rawTab } = value as Record<string, unknown>;
    const tab = deserializeCanvasTab(rawTab);
    if (!tab || isEditorSurface(tab) || typeof accountKey !== 'string' || !accountKey) return null;
    return { tab, accountKey };
  } catch {
    return null;
  }
}

export function parsePlayerPopoutPayload(raw: string | null): PlayerPopoutPayload | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    const rec = value as Record<string, unknown>;
    if (rec.view !== 'player' || typeof rec.projectId !== 'string' || !PROJECT_ID_RE.test(rec.projectId)) return null;
    return {
      projectId: rec.projectId,
      view: 'player',
      accountKey: typeof rec.accountKey === 'string' ? rec.accountKey : '',
      threadId: typeof rec.threadId === 'string' ? rec.threadId : '',
      slug: typeof rec.slug === 'string' ? rec.slug : '',
      title: typeof rec.title === 'string' && rec.title.trim() ? rec.title.trim() : 'Exec Player',
      ...(rec.draft === true ? { draft: true } : {}),
    };
  } catch {
    return null;
  }
}

/** The tab as the window sees it after a rename, save or page change. */
export function applyTabChange(tab: CanvasWorkspaceTab, change: Omit<CanvasTabChange, 'tabId'>): CanvasWorkspaceTab {
  const next = updateCanvasTab({ tabs: [tab], activeId: tab.id }, tab.id, change).tabs[0];
  return next?.kind === 'canvas' ? next : tab;
}
