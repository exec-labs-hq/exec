import type { WorkspaceTab } from './state.js';
import type { ChatWorkspaceTab } from './types.js';

export function canEmbedEditorChat(
  tab: WorkspaceTab | null,
  threadId: string,
): tab is ChatWorkspaceTab {
  return tab?.kind === 'chat' && !tab.detachedWindow && tab.threadId === threadId
    && !tab.planning && (!tab.delegation || tab.sessionId !== null);
}
