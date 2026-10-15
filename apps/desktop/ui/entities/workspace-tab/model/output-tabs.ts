import type { OutputOpenRequest } from './output-content.js';
import { createWorkspaceTabId } from './id.js';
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
  input: OutputOpenRequest & { conversationId: string },
): WorkspaceTabsState {
  const existing = state.tabs.find(
    (tab): tab is OutputWorkspaceTab => tab.kind === 'output' && tab.blockId === input.blockId,
  );
  const language = input.mediaType === 'application/json' ? 'json' : 'plaintext';
  if (existing) {
    const sameParts = existing.parts?.length === input.parts?.length
      && (existing.parts ?? []).every((part, index) => part.body === input.parts?.[index]?.body
        && part.artifactId === input.parts?.[index]?.artifactId);
    if (existing.conversationId === input.conversationId && existing.title === input.title
      && existing.body === input.body && existing.artifactId === input.artifactId
      && existing.mediaType === input.mediaType && existing.byteCount === input.byteCount && sameParts) {
      return { tabs: state.tabs, activeId: existing.id };
    }
    const refreshed: OutputWorkspaceTab = { ...existing, ...input, language };
    if (input.parts === undefined) delete refreshed.parts;
    return {
      tabs: state.tabs.map((tab) => (tab.id === existing.id
        ? refreshed
        : tab)),
      activeId: existing.id,
    };
  }
  const tab: OutputWorkspaceTab = {
    id: createWorkspaceTabId('output'),
    kind: 'output',
    title: input.title,
    blockId: input.blockId,
    conversationId: input.conversationId,
    body: input.body,
    artifactId: input.artifactId,
    language,
    mediaType: input.mediaType,
    byteCount: input.byteCount,
    ...(input.parts ? { parts: input.parts } : {}),
  };
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}
