import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { newArtifactTab, updateArtifactTab } from '../../../entities/workspace-tab/model/artifact-tabs.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { ArtifactWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import {
  artifactProjectDiscardDraft,
  artifactProjectDuplicate,
  artifactProjectList,
  artifactProjectPublishDraft,
} from '../../../platform/tauri/artifacts.js';
import { needsArtifactName } from '../model/artifact-name.js';
import type { ArtifactTabCommands } from '../model/contracts.js';
import { artifactDraftClose } from './draft-close-prompt.js';
import { artifactNameRequests } from './name-requests.js';
import { notifyArtifactChange } from './artifact-changes.js';

type DraftCommands = Pick<ArtifactTabCommands, 'saveArtifactDraft' | 'closeArtifactDraft' | 'duplicateArtifactTab'>;

interface TabState {
  workspaceTabsRef: { current: WorkspaceTabsState };
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  updateWorkspaceTabsForThread?: (threadId: string, update: (state: WorkspaceTabsState) => WorkspaceTabsState) => void;
}

/**
 * Save, close and duplicate. `latest` is the owner's always-current options ref, so these callbacks
 * stay stable while acting on current tab state; `place` shows a tab beside the chat.
 */
export function useArtifactDraftCommands(
  latest: RefObject<TabState>,
  place: (tab: ArtifactWorkspaceTab) => string,
): DraftCommands {
  const findTab = useCallback(
    (tabId: string) =>
      latest.current?.workspaceTabsRef.current.tabs.find(
        (item): item is ArtifactWorkspaceTab => item.id === tabId && item.kind === 'artifact',
      ),
    [latest],
  );

  const saveArtifactDraft = useCallback(
    async (tabId: string, title?: string): Promise<'saved' | 'needs-name'> => {
      const tab = findTab(tabId);
      if (!tab || !tab.draft) return 'saved';
      const name = title ?? tab.title;
      // A placeholder name is never saved into the project: the title asks for a real one instead.
      if (needsArtifactName(name)) {
        artifactNameRequests.raise(tabId);
        return 'needs-name';
      }
      const published = await artifactProjectPublishDraft({ thread_id: tab.threadId, slug: tab.slug, title: name });
      artifactNameRequests.clear(tabId);
      const update = (state: WorkspaceTabsState) => updateArtifactTab(state, tabId, {
        title: published.title,
        slug: published.slug,
        artifactId: published.artifactId,
        draft: false,
      });
      const current = latest.current;
      if (current?.updateWorkspaceTabsForThread) current.updateWorkspaceTabsForThread(tab.threadId, update);
      else current?.setWorkspaceTabs(update);
      notifyArtifactChange(tab.threadId);
      return 'saved';
    },
    [findTab, latest],
  );

  /** A draft that was never written to has nothing worth asking about. Any doubt counts as "has content". */
  const isEmptyDraft = useCallback(async (tab: ArtifactWorkspaceTab): Promise<boolean> => {
    try {
      const { artifacts } = await artifactProjectList({ thread_id: tab.threadId, draft: true });
      const row = artifacts.find((item) => item.artifactId === tab.artifactId);
      return row !== undefined && !row.missing && row.currentVersion === 0;
    } catch {
      return false;
    }
  }, []);

  const closeArtifactDraft = useCallback(
    async (tabId: string): Promise<'closed' | 'cancelled' | 'failed'> => {
      const tab = findTab(tabId);
      if (!tab?.draft) return 'closed';
      const empty = await isEmptyDraft(tab);
      const choice = await artifactDraftClose.ask({ tabId, title: tab.title, empty });
      try {
        if (choice === 'cancel') return 'cancelled';
        if (choice === 'save') {
          if ((await saveArtifactDraft(tabId)) === 'saved') return 'closed';
          // The tab stays open, brought into view so its title can ask for the name.
          place(tab);
          return 'cancelled';
        }
        // Keep is meaningful only for content; recheck after the dialog instead of trusting stale UI state.
        const keepEmpty = choice === 'keep' && await isEmptyDraft(tab);
        if (choice === 'discard' || keepEmpty) {
          await artifactProjectDiscardDraft({
            thread_id: tab.threadId,
            slug: tab.slug,
            ...(empty || keepEmpty ? { only_if_empty: true } : {}),
          });
          notifyArtifactChange(tab.threadId);
        }
        return 'closed';
      } catch {
        return 'failed';
      }
    },
    [findTab, isEmptyDraft, place, saveArtifactDraft],
  );

  const duplicateArtifactTab = useCallback(
    async (tabId: string): Promise<void> => {
      const tab = findTab(tabId);
      if (!tab) return;
      const copy = await artifactProjectDuplicate({ thread_id: tab.threadId, slug: tab.slug, draft: tab.draft });
      place(
        newArtifactTab({
          artifactId: copy.artifactId,
          slug: copy.slug,
          threadId: tab.threadId,
          title: copy.title,
          draft: true,
        }),
      );
      notifyArtifactChange(tab.threadId);
    },
    [findTab, place],
  );

  return { saveArtifactDraft, closeArtifactDraft, duplicateArtifactTab };
}
