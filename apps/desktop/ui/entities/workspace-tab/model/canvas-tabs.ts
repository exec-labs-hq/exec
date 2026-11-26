import { createWorkspaceTabId } from './id.js';
import { followCanvas } from './preview-tabs.js';
import { activateTab, type WorkspaceTabsState } from './state.js';
import type { CanvasWorkspaceTab } from './types.js';

export function newCanvasTab(project: {
  projectId: string; slug: string; threadId: string; title: string;
  pageId?: string | null; draft?: boolean; surface?: 'editor';
}): CanvasWorkspaceTab {
  return {
    id: createWorkspaceTabId('canvas'), kind: 'canvas',
    title: project.title, projectId: project.projectId,
    slug: project.slug, threadId: project.threadId,
    pageId: project.pageId ?? null,
    ...(project.surface ? { surface: project.surface } : {}),
    ...(project.draft ? { draft: true } : {}),
  };
}

/** True when the project is shown in the video editor rather than on the design canvas. */
export const isEditorSurface = (tab: Pick<CanvasWorkspaceTab, 'surface'>): boolean => tab.surface === 'editor';

/** Native project identity, never title or slug, determines an existing tab. */
export function openCanvasTab(state: WorkspaceTabsState, tab: CanvasWorkspaceTab): WorkspaceTabsState {
  const existing = state.tabs.find(candidate => candidate.kind === 'canvas'
    && candidate.threadId === tab.threadId && candidate.projectId === tab.projectId);
  return existing ? activateTab(state, existing.id)
    : { tabs: [...state.tabs, tab], activeId: tab.id };
}

export function updateCanvasTab(state: WorkspaceTabsState, tabId: string,
  change: { title?: string; pageId?: string | null; slug?: string; draft?: boolean }): WorkspaceTabsState {
  let changed = false;
  const tabs = state.tabs.map(tab => {
    if (tab.id !== tabId || tab.kind !== 'canvas') return tab;
    const title = change.title?.trim() || tab.title;
    const pageId = change.pageId === undefined ? tab.pageId : change.pageId;
    const slug = change.slug?.trim() || tab.slug;
    const saved = change.draft === false && tab.draft === true;
    if (title === tab.title && pageId === tab.pageId && slug === tab.slug && !saved) return tab;
    changed = true;
    const { draft: _draft, ...rest } = tab;
    return { ...(saved ? rest : tab), title, pageId, slug };
  });
  if (!changed) return state;
  const updated = tabs.find((tab): tab is CanvasWorkspaceTab => tab.id === tabId && tab.kind === 'canvas');
  return { ...state, tabs: updated ? followCanvas(tabs, updated) : tabs };
}

/** V1 restores only durable fields; live bytes, owners and paths are excluded. */
export function deserializeCanvasTab(value: unknown): CanvasWorkspaceTab | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (item.kind !== 'canvas') return null;
  const fields = ['id', 'title', 'projectId', 'slug', 'threadId'] as const;
  if (fields.some(field => {
    const value = item[field];
    return typeof value !== 'string' || !value.trim();
  })) return null;
  if (item.pageId !== null && typeof item.pageId !== 'string') return null;
  return {
    id: item.id as string, kind: 'canvas', title: item.title as string,
    projectId: item.projectId as string, slug: item.slug as string,
    threadId: item.threadId as string, pageId: item.pageId as string | null,
    ...(item.draft === true ? { draft: true } : {}),
    ...(item.surface === 'editor' ? { surface: 'editor' as const } : {}),
    // View-only access only ever narrows what a window may do, so it survives the round trip.
    ...(item.readOnly === true ? { readOnly: true } : {}),
    ...(typeof item.pinned === 'boolean' ? { pinned: item.pinned } : {}),
    ...(typeof item.unpinnedIndex === 'number' && Number.isInteger(item.unpinnedIndex)
      && item.unpinnedIndex >= 0 ? { unpinnedIndex: item.unpinnedIndex } : {}),
  };
}
