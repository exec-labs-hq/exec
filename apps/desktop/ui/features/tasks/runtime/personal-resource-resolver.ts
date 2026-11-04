import type { PersonalResourceClaim, PersonalResourceOpened } from '../../../platform/tauri/personal-resources.js';
import type { TaskBrowserOpen } from '../../../platform/tauri/browser-task.js';
import { mapOpenedResource } from '../model/personal-open-map.js';
import type { PanelResourceResolverPort } from '../model/resource-panel-ports.js';

export interface PersonalResourceOpenClient {
  open: (args: { threadId: string; resourceId: string; claim?: PersonalResourceClaim | null }) => Promise<PersonalResourceOpened>;
  browserOpen?: (threadId: string, resourceId: string, reopen: boolean) => Promise<TaskBrowserOpen>;
  releaseBrowser?: (labels: readonly string[]) => void;
}

/**
 * Resolves through native only. The claim is the one the first Open carried and is never refreshed here;
 * a restored tab has none, so native decides afresh and a stale declared file stays unavailable.
 */
export function createPersonalResourceResolver(
  client: PersonalResourceOpenClient,
  taskThreadId: () => string | null,
): PanelResourceResolverPort {
  return {
    release: (tab) => { if (tab.kind === 'browser') client.releaseBrowser?.([tab.webviewLabel]); },
    async resolve({ conversationId, ref, claim, reopen = false }) {
      const threadId = taskThreadId();
      if (!threadId) return { status: 'unavailable' };
      try {
        if (ref.kind === 'browser') {
          if (!client.browserOpen) return { status: 'unavailable', reason: 'unsupported' };
          const result = await client.browserOpen(threadId, ref.resourceId, reopen);
          if (result.type === 'unavailable') {
            return result.resourceId === ref.resourceId
              ? { status: 'unavailable', reason: 'browser_closed', canReopen: Boolean(result.reopenUrl) }
              : { status: 'unavailable' };
          }
          if (result.resource.resourceId !== ref.resourceId || result.resource.source.taskId !== conversationId
            || result.resource.source.threadId !== threadId) return { status: 'unavailable' };
          return { status: 'ready', title: result.resource.title, tab: result.tab };
        }
        const opened = await client.open({ threadId, resourceId: ref.resourceId, claim });
        // Native answered for a different resource: refuse rather than show it under this tab.
        if (opened.resourceId !== ref.resourceId || opened.threadId !== threadId) return { status: 'unavailable' };
        return mapOpenedResource(opened, claim);
      } catch {
        return { status: 'unavailable' };
      }
    },
  };
}
