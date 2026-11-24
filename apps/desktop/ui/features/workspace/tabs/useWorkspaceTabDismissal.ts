import { useCallback } from 'react';

import { chatTabDismissal } from '../../../entities/workspace-tab/model/chat-tabs.js';
import type { WorkspaceTab, WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { browserClose } from '../../../platform/tauri/browser.js';
import { computerClose } from '../../../platform/tauri/computer.js';
import { releaseVoiceInput, unbindVoiceConversation } from '../../../platform/tauri/voice.js';

interface UseWorkspaceTabDismissalOptions {
  workspaceTabs: WorkspaceTabsState;
}

/**
 * Releases the views of already-selected tabs: confirms unsaved work, then closes native Browser and
 * Computer surfaces. A false result means the tabs must stay open as the recovery owner.
 */
export async function dismissWorkspaceTabViews(tabs: readonly WorkspaceTab[]): Promise<boolean> {
  const dirty = tabs.filter(
    (tab) => (tab.kind === 'edit' || tab.kind === 'diff') && tab.dirty
      || tab.kind === 'markdown' && tab.content !== tab.savedContent,
  );
  if (dirty.length > 0) {
    const subject = dirty.length === 1 ? dirty[0]!.title : `${dirty.length} files`;
    if (!window.confirm(`Discard unsaved changes to ${subject}?`)) return false;
  }
  for (const tab of tabs) {
    if (tab.kind !== 'browser') continue;
    try {
      await browserClose(tab.webviewLabel);
    } catch {
      // The retained workspace tab is the recovery owner for the native
      // label. Its close control can safely request another bounded attempt.
      return false;
    }
  }
  for (const tab of tabs) {
    if (tab.kind === 'computer') {
      // The mirror is the only surface for the agent session; closing it ends the session.
      try {
        await computerClose();
      } catch {
        return false; // Keep its close control as the recovery owner.
      }
      continue;
    }
    if (tab.kind !== 'chat' || !tab.sessionId) continue;
    const dismissal = chatTabDismissal(tab);
    if (dismissal.unbindVoice) void unbindVoiceConversation(tab.sessionId).catch(() => undefined);
  }
  return true;
}

/** Dismisses tab views while preserving their underlying Harness conversations. */
export function useWorkspaceTabDismissal({ workspaceTabs }: UseWorkspaceTabDismissalOptions): {
  dismissWorkspaceTabs: (ids: readonly string[]) => Promise<boolean>;
} {
  const dismissWorkspaceTabs = useCallback(async (ids: readonly string[]): Promise<boolean> => {
    const idSet = new Set(ids);
    const tabs = workspaceTabs.tabs.filter((tab) => idSet.has(tab.id));
    if (!await dismissWorkspaceTabViews(tabs)) return false;
    if (idSet.has(workspaceTabs.activeId)) void releaseVoiceInput().catch(() => undefined);
    return true;
  }, [workspaceTabs]);

  return { dismissWorkspaceTabs };
}
