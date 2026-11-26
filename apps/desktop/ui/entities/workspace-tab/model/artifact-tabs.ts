import { createWorkspaceTabId } from './id.js';
import { activateTab, type WorkspaceTabsState } from './state.js';
import type { ArtifactWorkspaceTab } from './types.js';

export function newArtifactTab(artifact: {
  artifactId: string;
  slug: string;
  threadId: string;
  title: string;
  versionId?: string | null;
  draft?: boolean;
}): ArtifactWorkspaceTab {
  return {
    id: createWorkspaceTabId('artifact'),
    kind: 'artifact',
    title: artifact.title,
    artifactId: artifact.artifactId,
    slug: artifact.slug,
    threadId: artifact.threadId,
    versionId: artifact.versionId ?? null,
    ...(artifact.draft ? { draft: true } : {}),
  };
}

/**
 * The tab showing an artifact. `artifactId` is stable across saving a draft and never reused, so it
 * alone identifies an artifact; a folder name can belong to a draft and a saved artifact at once.
 */
export function findArtifactTab(
  state: Pick<WorkspaceTabsState, 'tabs'>,
  threadId: string,
  artifactId: string,
): ArtifactWorkspaceTab | undefined {
  return state.tabs.find(
    (candidate): candidate is ArtifactWorkspaceTab =>
      candidate.kind === 'artifact'
      && candidate.threadId === threadId
      && candidate.artifactId === artifactId,
  );
}

export function openArtifactTab(
  state: WorkspaceTabsState,
  tab: ArtifactWorkspaceTab,
): WorkspaceTabsState {
  const existing = findArtifactTab(state, tab.threadId, tab.artifactId);
  return existing
    ? activateTab(state, existing.id)
    : { tabs: [...state.tabs, tab], activeId: tab.id };
}

export function updateArtifactTitle(state: WorkspaceTabsState, resource: {
  threadId: string; artifactId: string; slug: string; draft: boolean; title: string;
}): WorkspaceTabsState {
  const tab = findArtifactTab(state, resource.threadId, resource.artifactId);
  return tab?.slug === resource.slug && Boolean(tab.draft) === resource.draft
    ? updateArtifactTab(state, tab.id, { title: resource.title })
    : state;
}

export function updateArtifactTab(
  state: WorkspaceTabsState,
  tabId: string,
  change: {
    title?: string;
    versionId?: string | null;
    slug?: string;
    artifactId?: string;
    draft?: boolean;
  },
): WorkspaceTabsState {
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.id !== tabId || tab.kind !== 'artifact') return tab;
    const title = change.title?.trim() || tab.title;
    const versionId = change.versionId === undefined ? tab.versionId : change.versionId;
    const slug = change.slug?.trim() || tab.slug;
    const artifactId = change.artifactId?.trim() || tab.artifactId;
    const saved = change.draft === false && tab.draft === true;
    if (
      title === tab.title
      && versionId === tab.versionId
      && slug === tab.slug
      && artifactId === tab.artifactId
      && !saved
    ) {
      return tab;
    }
    changed = true;
    const { draft: _draft, ...rest } = tab;
    return { ...(saved ? rest : tab), title, versionId, slug, artifactId };
  });
  return changed ? { ...state, tabs } : state;
}

export function deserializeArtifactTab(value: unknown): ArtifactWorkspaceTab | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (item.kind !== 'artifact') return null;
  const fields = ['id', 'title', 'artifactId', 'slug', 'threadId'] as const;
  if (
    fields.some((field) => {
      const candidate = item[field];
      return typeof candidate !== 'string' || !candidate.trim();
    })
  ) {
    return null;
  }
  if (
    item.versionId !== undefined
    && item.versionId !== null
    && typeof item.versionId !== 'string'
  ) {
    return null;
  }
  return {
    id: item.id as string,
    kind: 'artifact',
    title: item.title as string,
    artifactId: item.artifactId as string,
    slug: item.slug as string,
    threadId: item.threadId as string,
    versionId: (item.versionId as string | null | undefined) ?? null,
    ...(item.draft === true ? { draft: true } : {}),
    ...(typeof item.pinned === 'boolean' ? { pinned: item.pinned } : {}),
    ...(typeof item.unpinnedIndex === 'number'
    && Number.isInteger(item.unpinnedIndex)
    && item.unpinnedIndex >= 0
      ? { unpinnedIndex: item.unpinnedIndex }
      : {}),
  };
}
