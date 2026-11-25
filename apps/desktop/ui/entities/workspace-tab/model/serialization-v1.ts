import type { WorkspaceTab, WorkspaceTabsState } from './state.js';
import type { SerializedWorkspaceTab, SerializedWorkspaceTabsState } from './serialization-types.js';

/**
 * Whether a tab is worth carrying across a restart.
 *
 * A chat that was never sent is dropped because it holds nothing. Opening the
 * tab strip is enough to create one, so they accumulate quietly, and a
 * workspace that comes back with six identical "New chat" tabs hides the
 * conversations that do have something in them. Pinning one is an explicit
 * instruction to keep it, and that is honoured.
 */
function isPersistableWorkspaceTab(tab: WorkspaceTab): boolean {
  if (tab.kind === 'chat') return tab.sessionId !== null || tab.pinned === true;
  // A browser tab or computer mirror tab owns a live OS webview / stream,
  // not restorable state. Persisting it would resurrect a dead canvas with no
  // stream behind it, so it is dropped and reopened when the agent/person drives it.
  // A preview is a view of a canvas's timeline: it is reopened from the canvas, never restored alone.
  if (tab.kind === 'browser' || tab.kind === 'computer' || tab.kind === 'preview') return false;
  return true;
}

export function serializeWorkspaceTabs(state: WorkspaceTabsState): string {
  const persistable = state.tabs.filter(isPersistableWorkspaceTab);
  const activeId = persistable.some((tab) => tab.id === state.activeId)
    ? state.activeId
    : (persistable[0]?.id ?? '');
  const serialized: SerializedWorkspaceTabsState = {
    version: 1,
    activeId,
    tabs: persistable.map((tab) => {
      const base: SerializedWorkspaceTab = {
        id: tab.id,
        kind: tab.kind,
        title: tab.title,
        pinned: tab.pinned,
        unpinnedIndex: tab.unpinnedIndex,
      };
      switch (tab.kind) {
        case 'canvas':
          return {
            ...base,
            projectId: tab.projectId,
            slug: tab.slug,
            threadId: tab.threadId,
            pageId: tab.pageId,
            ...(tab.surface ? { surface: tab.surface } : {}),
            ...(tab.readOnly ? { readOnly: true } : {}),
            ...(tab.draft ? { draft: true } : {}),
          };
        case 'artifact':
          return {
            ...base,
            artifactId: tab.artifactId,
            slug: tab.slug,
            threadId: tab.threadId,
            versionId: tab.versionId,
            ...(tab.draft ? { draft: true } : {}),
          };
        case 'chat':
          return {
            ...base,
            sessionId: tab.sessionId,
            threadId: tab.threadId,
            harnessId: tab.harnessId,
            selectedModelId: tab.selectedModelId,
            ...(tab.planning ? { planning: true } : {}),
            delegation: tab.delegation,
            workerOutcome: tab.workerOutcome,
          };
        case 'terminal': {
          let launch = tab.launch;
          if (launch.kind === 'agent' && launch.prompt) {
            launch = {
              kind: 'agent',
              agentId: launch.agentId,
              agentName: launch.agentName,
              icon: launch.icon,
            };
          }
          return {
            ...base,
            slotId: tab.slotId,
            threadId: tab.threadId,
            cwd: tab.cwd,
            launch,
            pausedByArchive: tab.pausedByArchive,
            workerOutcome: tab.workerOutcome,
            delegation: tab.delegation,
          };
        }
        case 'edit':
          return {
            ...base,
            path: tab.path,
            language: tab.language,
            readOnly: tab.readOnly,
          };
        case 'markdown':
          return {
            ...base,
            path: tab.path ?? undefined,
            threadId: tab.threadId,
          };
        case 'diff':
          return {
            ...base,
            path: tab.path,
            relPath: tab.relPath,
            worktreePath: tab.worktreePath,
            mode: tab.mode,
            language: tab.language,
          };
        default:
          return base;
      }
    }),
  };
  return JSON.stringify(serialized);
}
