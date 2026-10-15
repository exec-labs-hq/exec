import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { canvasNameIssue } from './canvas-name.js';
import type { NameRequests } from './name-requests.js';

/** `needs-name` means nothing was saved and the canvas's title is now asking for a name. */
export type SaveOutcome = 'saved' | 'needs-name' | 'failed';

interface Ports {
  getTab: (tabId: string) => CanvasWorkspaceTab | undefined;
  /** Titles of the canvases already saved in this tab's project. */
  savedTitles: (tab: CanvasWorkspaceTab) => Promise<readonly string[]>;
  publish: (tabId: string, options?: { reopen?: boolean }) => Promise<boolean>;
  requests: NameRequests;
}

/**
 * The one way an unsaved canvas is saved. A canvas keeps its name only if the name is real and unique;
 * otherwise nothing is saved and the title is asked for a name, wherever the save came from.
 */
export function createNamedSave({ getTab, savedTitles, publish, requests }: Ports) {
  return async (tabId: string, options?: { reopen?: boolean }): Promise<SaveOutcome> => {
    const tab = getTab(tabId);
    if (!tab?.draft) return 'failed';
    let issue;
    try {
      issue = canvasNameIssue(tab.title, await savedTitles(tab));
    } catch {
      return 'failed';
    }
    if (issue) {
      requests.raise(tabId, issue);
      return 'needs-name';
    }
    requests.clear(tabId);
    return (await publish(tabId, options)) ? 'saved' : 'failed';
  };
}
