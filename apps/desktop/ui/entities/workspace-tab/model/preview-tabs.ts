import { createWorkspaceTabId } from './id.js';
import { activateTab, type WorkspaceTabsState } from './state.js';
import type { WorkspaceTab } from './state.js';
import type { CanvasWorkspaceTab, PreviewWorkspaceTab } from './types.js';

const previewTitle = (canvasTitle: string): string => `${canvasTitle} preview`;

/** The tab that plays this canvas, if one is open. Native project identity decides, never title or slug. */
export function findPreviewTab(
  state: Pick<WorkspaceTabsState, 'tabs'>,
  threadId: string,
  projectId: string,
): PreviewWorkspaceTab | undefined {
  return state.tabs.find(
    (candidate): candidate is PreviewWorkspaceTab =>
      candidate.kind === 'preview' && candidate.threadId === threadId && candidate.projectId === projectId,
  );
}

export function newPreviewTab(canvas: Pick<CanvasWorkspaceTab, 'projectId' | 'slug' | 'threadId' | 'title' | 'draft'>): PreviewWorkspaceTab {
  return {
    id: createWorkspaceTabId('preview'),
    kind: 'preview',
    title: previewTitle(canvas.title),
    projectId: canvas.projectId,
    slug: canvas.slug,
    threadId: canvas.threadId,
    ...(canvas.draft ? { draft: true } : {}),
  };
}

/** One preview per canvas: asking again shows the one that is open. */
export function openPreviewTab(state: WorkspaceTabsState, tab: PreviewWorkspaceTab): WorkspaceTabsState {
  const existing = findPreviewTab(state, tab.threadId, tab.projectId);
  return existing ? activateTab(state, existing.id) : { tabs: [...state.tabs, tab], activeId: tab.id };
}

/**
 * A canvas that is renamed or saved moves its folder. Its preview follows, or it would reopen a project
 * that is no longer where it looked.
 */
export function followCanvas(tabs: WorkspaceTab[], canvas: CanvasWorkspaceTab): WorkspaceTab[] {
  let changed = false;
  const next = tabs.map((tab): WorkspaceTab => {
    if (tab.kind !== 'preview' || tab.threadId !== canvas.threadId || tab.projectId !== canvas.projectId) return tab;
    const title = previewTitle(canvas.title);
    if (tab.slug === canvas.slug && tab.title === title && Boolean(tab.draft) === Boolean(canvas.draft)) return tab;
    changed = true;
    const { draft: _draft, ...rest } = tab;
    return { ...rest, title, slug: canvas.slug, ...(canvas.draft ? { draft: true } : {}) };
  });
  return changed ? next : tabs;
}
