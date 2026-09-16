import type { WorkspaceTabsState } from './state.js';
import type { TerminalLaunch } from './types.js';
import type { SerializedWorkspaceTabsState } from './serialization-types.js';

export function deserializeWorkspaceTabs(raw: string): WorkspaceTabsState | null {
  try {
    const parsed = JSON.parse(raw) as Partial<SerializedWorkspaceTabsState>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.tabs)) return null;
    const tabs: WorkspaceTabsState['tabs'] = [];
    for (const item of parsed.tabs) {
      if (!item.id || !item.kind || !item.title) continue;
      switch (item.kind) {
        case 'chat':
          tabs.push({
            id: item.id,
            kind: 'chat',
            title: item.title,
            pinned: item.pinned,
            unpinnedIndex: item.unpinnedIndex,
            sessionId: item.sessionId ?? null,
            threadId: item.threadId ?? null,
            harnessId: item.harnessId ?? null,
            selectedModelId: item.selectedModelId ?? null,
          });
          break;
        case 'terminal': {
          if (!item.slotId || !item.threadId || !item.cwd || !item.launch) continue;
          const launch: TerminalLaunch = item.launch.kind === 'agent-session'
            ? { kind: 'shell' }
            : item.launch;
          tabs.push({
            id: item.id,
            kind: 'terminal',
            title: item.launch.kind === 'agent-session' ? 'Terminal' : item.title,
            pinned: item.pinned,
            unpinnedIndex: item.unpinnedIndex,
            slotId: item.slotId,
            threadId: item.threadId,
            cwd: item.cwd,
            launch,
          });
          break;
        }
        case 'plan':
          if (!item.planId) continue;
          tabs.push({
            id: item.id,
            kind: 'plan',
            title: item.title,
            pinned: item.pinned,
            unpinnedIndex: item.unpinnedIndex,
            planId: item.planId,
          });
          break;
        case 'edit':
          if (!item.path) continue;
          tabs.push({
            id: item.id,
            kind: 'edit',
            title: item.title,
            pinned: item.pinned,
            unpinnedIndex: item.unpinnedIndex,
            path: item.path,
            content: null,
            savedContent: null,
            language: item.language ?? 'plaintext',
            dirty: false,
            readOnly: item.readOnly ?? false,
            metadata: null,
            error: null,
            hasErrors: false,
          });
          break;
        case 'markdown':
          if (!item.threadId) continue;
          tabs.push({
            id: item.id,
            kind: 'markdown',
            title: item.title,
            pinned: item.pinned,
            unpinnedIndex: item.unpinnedIndex,
            path: item.path ?? null,
            threadId: item.threadId,
            content: '',
            savedContent: '',
            metadata: null,
          });
          break;
        case 'diff':
          if (!item.path || !item.relPath || !item.worktreePath) continue;
          tabs.push({
            id: item.id,
            kind: 'diff',
            title: item.title,
            pinned: item.pinned,
            unpinnedIndex: item.unpinnedIndex,
            path: item.path,
            relPath: item.relPath,
            worktreePath: item.worktreePath,
            mode: item.mode ?? 'diff',
            original: null,
            content: null,
            savedContent: null,
            language: item.language ?? 'plaintext',
            dirty: false,
            error: null,
            hasErrors: false,
            reviewFinding: null,
          });
          break;
      }
    }
    const activeId = parsed.activeId && tabs.some((tab) => tab.id === parsed.activeId)
      ? parsed.activeId
      : (tabs[0]?.id ?? '');
    return { tabs, activeId };
  } catch {
    return null;
  }
}
