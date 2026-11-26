import { useCallback, useEffect, useRef } from 'react';
import {
  newArtifactTab,
  updateArtifactTab,
  updateArtifactTitle,
} from '../../../entities/workspace-tab/model/artifact-tabs.js';
import type { ArtifactWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import {
  artifactProjectCreate,
  artifactProjectList,
  artifactProjectRename,
  artifactProjectRestore,
} from '../../../platform/tauri/artifacts.js';
import type { ArtifactTabCommands } from '../model/contracts.js';
import { useAgentOpenedArtifact } from './useAgentOpenedArtifact.js';
import { useArtifactDraftCommands } from './useArtifactDraftCommands.js';
import { useArtifactPlacement, type ArtifactPlacementOptions } from './useArtifactPlacement.js';

interface Options extends ArtifactPlacementOptions {
  accountId?: string | null;
  onError: (message: string) => void;
}

export function useArtifactTabCommands(options: Options): ArtifactTabCommands {
  const latest = useRef(options);
  latest.current = options;
  const account = useRef({ id: options.accountId });
  if (account.current.id !== options.accountId) {
    account.current = { id: options.accountId };
  }
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const reconcile = useCallback((
    tab: ArtifactWorkspaceTab,
    change: Parameters<typeof updateArtifactTab>[2],
    scope: typeof account.current,
  ) => {
    if (!mounted.current || account.current !== scope) return;
    const current = latest.current;
    const update = (state: WorkspaceTabsState) => state.tabs.some((item) =>
      item.id === tab.id && item.kind === 'artifact'
      && item.artifactId === tab.artifactId && item.threadId === tab.threadId,
    )
      ? updateArtifactTab(state, tab.id, change) : state;
    const owner = current.activeThreadIdRef ? current.activeThreadIdRef.current : current.activeThreadId;
    if (current.updateWorkspaceTabsForThread) {
      current.updateWorkspaceTabsForThread(tab.threadId, update);
    } else if (owner === tab.threadId) {
      current.setWorkspaceTabs(update);
    }
  }, []);

  const place = useArtifactPlacement(latest);

  const createArtifactTab = useCallback(async (): Promise<string | null> => {
    const threadId = latest.current.activeThreadId;
    if (!threadId) {
      latest.current.onError('Open a project before creating an artifact.');
      return null;
    }
    try {
      const created = await artifactProjectCreate({
        thread_id: threadId,
        title: 'Untitled artifact',
        draft: true,
      });
      if (latest.current.activeThreadId !== threadId) return null;
      return place(
        newArtifactTab({
          artifactId: created.artifactId,
          slug: created.slug,
          threadId,
          title: created.title,
          draft: true,
        }),
      );
    } catch {
      latest.current.onError('Artifact could not be created. Try again.');
      return null;
    }
  }, [place]);

  const openArtifactTab = useCallback(
    async (
      slug: string,
      expectedArtifactId?: string,
      draft = false,
    ): Promise<string | null> => {
      const threadId = latest.current.activeThreadId;
      if (!threadId) {
        latest.current.onError('Open a project before opening an artifact.');
        return null;
      }
      try {
        const { artifacts } = await artifactProjectList({
          thread_id: threadId,
          ...(draft ? { draft: true } : {}),
        });
        if (latest.current.activeThreadId !== threadId) return null;
        let found = artifacts.find((item) =>
          expectedArtifactId !== undefined ? item.artifactId === expectedArtifactId : item.slug === slug,
        );
        // Publication changes the root and slug; an old card still carries the stable identity.
        if (!found && expectedArtifactId !== undefined) {
          const other = await artifactProjectList({ thread_id: threadId, draft: !draft });
          if (latest.current.activeThreadId !== threadId) return null;
          found = other.artifacts.find((item) => item.artifactId === expectedArtifactId);
        }
        if (!found || found.missing || !found.artifactId) {
          latest.current.onError('This artifact could not be found.');
          return null;
        }
        return place(
          newArtifactTab({
            artifactId: found.artifactId,
            slug: found.slug,
            threadId,
            title: found.title,
            draft: found.draft,
          }),
        );
      } catch {
        latest.current.onError('Artifact could not be opened. Try again.');
        return null;
      }
    },
    [place],
  );

  const renameArtifactTab = useCallback(
    async (tabId: string, title: string): Promise<void> => {
      const tab = latest.current.workspaceTabsRef.current.tabs.find(
        (item): item is ArtifactWorkspaceTab => item.id === tabId && item.kind === 'artifact',
      );
      if (!tab) return;
      const scope = account.current;
      const renamed = await artifactProjectRename({
        thread_id: tab.threadId,
        slug: tab.slug,
        title,
        draft: tab.draft,
      });
      reconcile(tab, { title: renamed.title }, scope);
    },
    [reconcile],
  );

  const selectArtifactVersion = useCallback((tabId: string, versionId: string | null): void => {
    latest.current.setWorkspaceTabs((state) =>
      updateArtifactTab(state, tabId, { versionId }),
    );
  }, []);

  const restoreArtifactVersion = useCallback(async (tabId: string, versionId: string): Promise<void> => {
    const tab = latest.current.workspaceTabsRef.current.tabs.find(
      (item): item is ArtifactWorkspaceTab => item.id === tabId && item.kind === 'artifact',
    );
    if (!tab) return;
    const scope = account.current;
    await artifactProjectRestore({
      thread_id: tab.threadId,
      slug: tab.slug,
      version_id: versionId,
      draft: tab.draft,
    });
    // Restoring mints a new newest version, so the tab goes back to following the latest one.
    reconcile(tab, { versionId: null }, scope);
  }, [reconcile]);

  const drafts = useArtifactDraftCommands(latest, place);

  useAgentOpenedArtifact({
    activeThreadId: options.activeThreadId,
    workspaceTabsRef: options.workspaceTabsRef,
    openArtifactTab,
    onRenamed: (event) => {
      const current = latest.current;
      const update = (state: WorkspaceTabsState) => updateArtifactTitle(state, event);
      const owner = current.activeThreadIdRef ? current.activeThreadIdRef.current : current.activeThreadId;
      if (current.updateWorkspaceTabsForThread) current.updateWorkspaceTabsForThread(event.threadId, update);
      else if (owner === event.threadId) current.setWorkspaceTabs(update);
    },
  });

  return {
    createArtifactTab,
    openArtifactTab,
    renameArtifactTab,
    ...drafts,
    selectArtifactVersion,
    restoreArtifactVersion,
  };
}
