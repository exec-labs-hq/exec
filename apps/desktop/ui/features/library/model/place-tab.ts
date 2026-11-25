import { createUntitledChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { canEmbedEditorChat } from '../../../entities/workspace-tab/model/editor-chat.js';
import { isEditorSurface, openCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import { openArtifactTab } from '../../../entities/workspace-tab/model/artifact-tabs.js';
import type { WorkspaceTab, WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';

function isPrimaryCandidate(
  candidate: WorkspaceTab,
  selectedId: string,
  splitTabIds?: ReadonlySet<string>,
): boolean {
  return candidate.id !== selectedId
    && !splitTabIds?.has(candidate.id)
    && candidate.kind !== 'canvas'
    && candidate.kind !== 'artifact'
    && candidate.kind !== 'browser';
}

/** Opening from Library keeps the previous primary tab beside the selected item. */
export function placeLibraryTab(
  state: WorkspaceTabsState,
  tab: WorkspaceTab,
  threadId: string,
  splitTabIds?: ReadonlySet<string>,
): {
  state: WorkspaceTabsState;
  tabId: string;
} {
  const existing = state.tabs.find(candidate => candidate.id === tab.id
    || (candidate.kind === 'canvas' && tab.kind === 'canvas' && candidate.projectId === tab.projectId)
    || (candidate.kind === 'artifact' && tab.kind === 'artifact' && candidate.artifactId === tab.artifactId)
    || (candidate.kind === 'browser' && tab.kind === 'browser' && candidate.url === tab.url)
    || ((candidate.kind === 'edit' || candidate.kind === 'markdown')
      && (tab.kind === 'edit' || tab.kind === 'markdown') && tab.path !== null && candidate.path === tab.path));
  const hydrate = existing?.kind === 'edit' && tab.kind === 'edit' && existing.content === null && tab.content !== null
    || existing?.kind === 'markdown' && tab.kind === 'markdown' && existing.path !== null && existing.metadata === null && tab.metadata !== null;
  const selected = existing ? hydrate ? { ...existing, ...tab, id: existing.id } : existing : tab;
  const editor = selected.kind === 'canvas' && isEditorSurface(selected);
  const isCompanion = (candidate: WorkspaceTab) =>
    isPrimaryCandidate(candidate, selected.id, splitTabIds) && (!editor || canEmbedEditorChat(candidate, threadId));
  const primary = state.tabs.find(candidate => candidate.id === state.activeId && isCompanion(candidate))
    ?? state.tabs.find(candidate => candidate.kind === 'chat' && isCompanion(candidate))
    ?? state.tabs.find(isCompanion)
    ?? createUntitledChat(threadId);
  const seeded = state.tabs.some(candidate => candidate.id === primary.id)
    ? state : { ...state, tabs: [...state.tabs, primary] };
  let opened = seeded;
  if (selected.kind === 'canvas') {
    const current = existing?.kind === 'canvas' && tab.kind === 'canvas'
      && (existing.slug !== tab.slug || existing.draft !== tab.draft || existing.surface !== tab.surface)
      ? { ...existing, slug: tab.slug, draft: tab.draft, ...(tab.surface ? { surface: tab.surface } : {}) } : null;
    const base = current ? { ...seeded, tabs: seeded.tabs.map(value => value.id === current.id ? current : value) } : seeded;
    opened = openCanvasTab(base, current ?? selected);
  } else if (selected.kind === 'artifact') opened = openArtifactTab(seeded, selected);
  else if (!existing) opened = { ...seeded, tabs: [...seeded.tabs, selected] };
  else if (hydrate) opened = { ...seeded, tabs: seeded.tabs.map(value => value.id === existing.id ? selected : value) };
  return { state: { ...opened, activeId: primary.id }, tabId: selected.id };
}
