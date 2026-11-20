import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { canvasNameIssue } from './canvas-name.js';
import type { NameRequests } from './name-requests.js';

/** `needs-name` means nothing was saved and the canvas's title is now asking for a name. */
export type SaveOutcome = 'saved' | 'needs-name' | 'failed';

interface Ports {
  getTab: (tabId: string) => CanvasWorkspaceTab | undefined;
  settleTitle?: (tabId: string) => Promise<boolean> | undefined;
  /** Titles of the canvases already saved in this tab's project. */
  savedTitles: (tab: CanvasWorkspaceTab) => Promise<readonly string[]>;
  publish: (tabId: string, options?: { reopen?: boolean }) => Promise<boolean>;
  requests: NameRequests;
}

/**
 * The one way an unsaved canvas is saved. A canvas keeps its name only if the name is real and unique;
 * otherwise nothing is saved and the title is asked for a name, wherever the save came from.
 */
export function createNamedSave({ getTab, settleTitle, savedTitles, publish, requests }: Ports) {
  return async (tabId: string, options?: { reopen?: boolean }): Promise<SaveOutcome> => {
    const tab = getTab(tabId);
    if (!tab?.draft || tab.readOnly) return 'failed';
    const pendingTitle = settleTitle?.(tabId);
    let names: readonly string[];
    try {
      names = await savedTitles(tab);
    } catch {
      return 'failed';
    }
    // Save can be the click that blurs the title input. Wait for that edit before checking names.
    if (pendingTitle && !(await pendingTitle)) return 'failed';
    const latestRename = settleTitle?.(tabId);
    if (latestRename && !(await latestRename)) return 'failed';
    const current = getTab(tabId);
    if (!current?.draft || current.readOnly || current.projectId !== tab.projectId || current.threadId !== tab.threadId)
      return 'failed';
    const issue = canvasNameIssue(current.title, names);
    if (issue) {
      requests.raise(tabId, issue);
      return 'needs-name';
    }
    requests.clear(tabId);
    return (await publish(tabId, options)) ? 'saved' : 'failed';
  };
}
