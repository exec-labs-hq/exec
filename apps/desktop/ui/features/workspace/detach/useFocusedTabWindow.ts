import { useEffect, useState } from 'react';

import type { ChatWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import { on } from '../../../platform/tauri/events.js';

/**
 * The key of the tab window the person last worked in, until they come back to this window.
 * Voice reads it: a hotkey pressed in a chat's window is meant for that chat.
 */
export function useFocusedTabWindow(): string | null {
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    let mounted = true;
    let stop: (() => void) | null = null;
    void on('studio://popout-focused', ({ tabId }) => setKey(tabId))
      .then((off) => { if (mounted) stop = off; else off(); });
    const backHere = (): void => setKey(null);
    window.addEventListener('focus', backHere);
    return () => {
      mounted = false;
      stop?.();
      window.removeEventListener('focus', backHere);
    };
  }, []);
  return key;
}

/**
 * The chat shown in the focused tab window, or null when that window holds anything else, is gone,
 * or belongs to a worktree outside the open project (Voice stays with the project on screen).
 */
export function chatInTabWindow(
  key: string | null,
  tabs: readonly WorkspaceTab[],
  inOpenProject: (threadId: string | null) => boolean,
): ChatWorkspaceTab | null {
  if (!key) return null;
  const tab = tabs.find((item) => item.detachedWindow === key);
  return tab?.kind === 'chat' && tab.sessionId && inOpenProject(tab.threadId) ? tab : null;
}
