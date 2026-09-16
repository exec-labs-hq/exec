import { createWorkspaceTabId } from './id.js';
import { activateTab } from './state.js';
import type { WorkspaceTabsState } from './state.js';
import type { OutputWorkspaceTab } from './types.js';

/**
 * Open transcript content in the centre pane, the way a file opens.
 *
 * Re-opening the same block focuses the tab that already exists rather than
 * adding another, so a long agent run cannot bury the chat under its own output.
 */
export function openOutputTab(
  state: WorkspaceTabsState,
  input: {
    blockId: string;
    conversationId: string;
    title: string;
    body: string | null;
    artifactId: string | null;
    mediaType: string | null;
    byteCount: number | null;
  },
): WorkspaceTabsState {
  const existing = state.tabs.find(
    (tab): tab is OutputWorkspaceTab => tab.kind === 'output' && tab.blockId === input.blockId,
  );
  if (existing) {
    if (input.body !== null && existing.body === null) {
      return {
        tabs: state.tabs.map((tab) => (tab.id === existing.id
          ? { ...tab, body: input.body, byteCount: input.byteCount ?? existing.byteCount }
          : tab)),
        activeId: existing.id,
      };
    }
    return activateTab(state, existing.id);
  }
  const tab: OutputWorkspaceTab = {
    id: createWorkspaceTabId('output'),
    kind: 'output',
    title: input.title,
    blockId: input.blockId,
    conversationId: input.conversationId,
    body: input.body,
    artifactId: input.artifactId,
    language: input.mediaType === 'application/json' ? 'json' : 'plaintext',
    mediaType: input.mediaType,
    byteCount: input.byteCount,
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}
