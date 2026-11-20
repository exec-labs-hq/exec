import type { CanvasWorkspaceTab } from "../../../entities/workspace-tab/model/types.js";
import { studioProjectDiscardDraft, studioProjectPublishDraft } from "../../../platform/tauri/studio/projects.js";
import type { CanvasTabChange } from "../model/contracts.js";
import { reportCloseFailure } from "./close-diagnostics.js";

export const SAVING_COPY = "Saving this canvas. One moment.";
export const CLOSING_COPY = "Closing this canvas. One moment.";

interface Ports {
  getTab: (tabId: string) => CanvasWorkspaceTab | undefined;
  /** Settles and closes the canvas natively, leaving its tab alone. False when it could not be closed. */
  closeTab: (tabId: string) => Promise<boolean>;
  /** Explicit Ignore releases the native client without recovering or draining unwanted edits. */
  discardTab: (tabId: string) => Promise<boolean>;
  onTabChange: (change: CanvasTabChange) => void;
  notify: () => void;
  isRetired: () => boolean;
}

/**
 * Saving and discarding an unsaved canvas (contracts 11.11). Both need the canvas CLOSED, because native
 * moves or removes its folder. While one runs, the project is sealed so the pane cannot reopen it, and a
 * reopen is requested afterwards so the pane picks up the retargeted tab (or recovers the draft on failure).
 */
export function createDraftLifecycle(ports: Ports) {
  const sealed = new Map<string, string>();
  const reopened = new Map<string, number>();

  const requestReopen = (projectId: string) => {
    if (ports.isRetired() || sealed.has(projectId)) return;
    reopened.set(projectId, (reopened.get(projectId) ?? 0) + 1);
    ports.notify();
  };

  const finish = (projectId: string, reopen: boolean) => {
    sealed.delete(projectId);
    if (reopen) requestReopen(projectId);
    else ports.notify();
  };

  async function run(tabId: string, work: (tab: CanvasWorkspaceTab) => Promise<void>, reopenOnSuccess: boolean, disposition: 'save' | 'discard' | 'empty' = 'save') {
    const discard = disposition === 'discard';
    const tab = ports.getTab(tabId);
    if (!tab?.draft || tab.readOnly || ports.isRetired() || sealed.has(tab.projectId)) { reportCloseFailure(discard ? 'discard-refused' : 'close-refused'); return false; }
    sealed.set(tab.projectId, disposition === 'save' ? SAVING_COPY : CLOSING_COPY);
    let done = false;
    try {
      if (!(await (discard ? ports.discardTab(tabId) : ports.closeTab(tabId)))) { reportCloseFailure(discard ? 'discard-session' : 'close-session'); return false; }
      if (ports.isRetired()) return false;
      await work(tab);
      if (ports.isRetired()) return false;
      done = true;
      return true;
    } catch (error) {
      reportCloseFailure(discard ? 'discard-native' : 'close-native', error);
      return false;
    } finally {
      finish(tab.projectId, !done || reopenOnSuccess);
    }
  }

  return {
    isSealed: (projectId: string) => sealed.has(projectId),
    refusal: (projectId: string) => sealed.get(projectId) ?? null,
    /** Bumps whenever a pane should admit this project again; a primitive for `useSyncExternalStore`. */
    reopenCount: (projectId: string) => reopened.get(projectId) ?? 0,
    requestReopen,
    publish: (tabId: string, options?: { reopen?: boolean }) =>
      run(
        tabId,
        async (tab) => {
          const result = await studioProjectPublishDraft({ thread_id: tab.threadId, project_id: tab.projectId, slug: tab.slug });
          // A close removes the tab next; retargeting it would readmit its pane before removal.
          if (!ports.isRetired() && options?.reopen !== false)
            ports.onTabChange({ tabId, slug: result.slug, draft: false });
        },
        options?.reopen !== false,
      ),
    /** Closes the canvas and leaves its draft folder alone; the caller removes the tab afterwards. */
    keep: (tabId: string) => run(tabId, async () => {}, false),
    /**
     * The caller removes the tab afterwards, so a discarded draft is never reopened. `onlyIfEmpty` is for the
     * Close a person chose on a canvas that had nothing in it: content that arrives meanwhile keeps the draft.
     */
    discard: (tabId: string, onlyIfEmpty = false) =>
      run(
        tabId,
        async (tab) => {
          await studioProjectDiscardDraft({
            thread_id: tab.threadId, project_id: tab.projectId, slug: tab.slug,
            ...(onlyIfEmpty ? { only_if_empty: true } : {}),
          });
        },
        false,
        onlyIfEmpty ? 'empty' : 'discard',
      ),
  };
}
