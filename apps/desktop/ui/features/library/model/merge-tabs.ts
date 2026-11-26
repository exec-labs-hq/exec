import type { WorkspaceTab, WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { LibraryItem, LibraryLocation } from './types.js';
import { libraryPathKey } from './locations.js';

export type LibraryCandidate = LibraryItem & { emptyAllocation?: boolean };
export type OwnedWorkspaceTab = WorkspaceTab & { ownerThreadId?: string };
export const libraryObjectKey = (locationKey: string, kind: string, objectId: string) =>
  JSON.stringify([locationKey, kind, objectId]);

export function libraryOpenTabs(
  current: WorkspaceTabsState, activeThreadId: string | null, cached: Record<string, WorkspaceTabsState>,
): OwnedWorkspaceTab[] {
  const states = { ...cached };
  if (activeThreadId) states[activeThreadId] = current;
  return Object.entries(states).flatMap(([threadId, state]) =>
    state.tabs.map(tab => (tab.kind === 'edit' ? { ...tab, ownerThreadId: threadId } : tab)),
  );
}

/** Attach live tab state without resurrecting a draft already published by native storage. */
export function mergeLibraryTabs(
  candidates: readonly LibraryCandidate[], locations: readonly LibraryLocation[], tabs: readonly OwnedWorkspaceTab[],
): LibraryItem[] {
  const byThread = new Map<string, LibraryLocation>();
  for (const loc of locations) {
    const ids = loc.threadIds?.length ? loc.threadIds : loc.threadId ? [loc.threadId] : [];
    for (const id of ids) byThread.set(id, loc);
  }
  const byLocation = new Map(locations.map(loc => [loc.key, loc]));
  const items = new Map<string, LibraryCandidate>();
  for (const item of candidates) {
    const key = item.objectId ? libraryObjectKey(item.locationKey, item.kind, item.objectId) : item.id;
    const previous = items.get(key);
    if (!previous || item.state === 'saved') items.set(key, { ...item });
  }
  for (const tab of tabs) {
    if (tab.kind === 'edit') {
      for (const [key, item] of items) {
        if (item.kind !== 'file' && item.kind !== 'generation') continue;
        if (item.state !== 'saved') continue;
        const location = byLocation.get(item.locationKey);
        if (!location) continue;
        const path = item.path ?? `${location.path === '/' ? '' : location.path}/${item.relativePath}`;
        if (tab.path === path && (!item.open || !item.modified || tab.dirty)) {
          items.set(key, {
            ...item, tabId: tab.id, open: true, modified: Boolean(item.modified || tab.dirty),
            ...(tab.ownerThreadId ? { ownerThreadId: tab.ownerThreadId } : {}),
            ...(tab.content !== null ? { content: tab.content } : {}),
          });
        }
      }
      continue;
    }
    if (tab.kind !== 'markdown' && tab.kind !== 'canvas' && tab.kind !== 'artifact') continue;
    const location = byThread.get(tab.threadId);
    if (!location) continue;
    if (tab.kind === 'markdown') {
      const prefix = location.path === '/' ? '/' : `${location.path}/`;
      const relativePath = tab.path ? libraryPathKey(tab.path).slice(prefix.length) : '';
      if (tab.path && !libraryPathKey(tab.path).startsWith(prefix)) continue;
      const id = tab.path
        ? JSON.stringify([location.key, 'file', relativePath])
        : JSON.stringify([location.key, 'draft-file', tab.threadId, tab.id]);
      const found = items.get(id);
      const modified = tab.content !== tab.savedContent;
      const loaded = !tab.path || tab.metadata !== null || tab.content !== '' || tab.savedContent !== '';
      if (found?.open && found.modified && !modified) continue;
      items.set(id, {
        ...found, id, kind: 'file', state: tab.path ? 'saved' : 'draft', locationKey: location.key,
        title: tab.title, relativePath, ...(tab.path ? { path: tab.path } : {}),
        updatedAt: found?.updatedAt ?? tab.metadata?.modifiedAt ?? 0,
        tabId: tab.id, ownerThreadId: tab.threadId, open: true, modified,
        ...(loaded ? { content: tab.content } : {}),
      });
      continue;
    }
    const objectId = tab.kind === 'canvas' ? tab.projectId : tab.artifactId;
    const key = libraryObjectKey(location.key, tab.kind, objectId);
    const found = items.get(key);
    const state = found?.state === 'saved' || !tab.draft ? 'saved' : 'draft';
    const publishedSinceRead = found?.state === 'draft' && !tab.draft;
    const slug = publishedSinceRead ? tab.slug : found?.slug ?? tab.slug;
    const editor = (tab.kind === 'canvas' && tab.surface === 'editor') || found?.surface === 'editor';
    const folder = tab.kind === 'artifact' ? 'artifacts' : editor ? 'editor' : 'canvases';
    items.set(key, {
      ...found, id: found?.id ?? key, kind: tab.kind, state, locationKey: location.key,
      title: publishedSinceRead ? tab.title : found?.title ?? tab.title,
      relativePath: (!publishedSinceRead && found?.relativePath)
        || (state === 'draft' ? '' : `${folder}/${slug}`),
      ...(editor ? { surface: 'editor' as const } : {}),
      updatedAt: found?.updatedAt ?? 0, objectId, slug, tabId: tab.id, ownerThreadId: tab.threadId, open: true,
    });
  }
  return [...items.values()].filter(item => item.state === 'saved' || !item.emptyAllocation || item.open)
    .map(({ emptyAllocation: _empty, ...item }) => item);
}
