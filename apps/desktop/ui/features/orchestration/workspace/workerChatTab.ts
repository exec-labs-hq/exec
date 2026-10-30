import { openStoredChatTab } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { revealTab, type WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { ChatWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { WorkerView } from '../model/contracts.js';

/** A managed worker without a conversation is a read-only chat placeholder. */
export function openWorkerChatTab(
  state: WorkspaceTabsState,
  worker: WorkerView,
  threadId: string,
  activate = true,
): WorkspaceTabsState {
  if (worker.interfaceMode === 'external' || !worker.harnessId) return state;
  const existing = state.tabs.find((tab) => tab.kind === 'chat' && worker.conversationId && tab.sessionId === worker.conversationId)
    ?? state.tabs.find((tab) => (tab.kind === 'chat' || tab.kind === 'terminal') && tab.delegation?.workerId === worker.id);
  const tab: ChatWorkspaceTab = {
    id: existing?.id ?? `worker-tab-${worker.id}`,
    kind: 'chat',
    title: existing?.kind === 'chat' ? existing.title : worker.title,
    sessionId: worker.conversationId,
    threadId,
    harnessId: worker.harnessId,
    selectedModelId: worker.modelId,
    delegation: { workerId: worker.id, roleName: worker.roleName },
    ...(existing?.pinned ? { pinned: true, unpinnedIndex: existing.unpinnedIndex } : {}),
    ...(existing?.revealed || activate || (existing?.kind === 'chat' && !existing.delegation) ? { revealed: true } : {}),
    ...(!worker.conversationId ? { workerOutcome: {
      liveness: worker.liveness, failureCode: worker.failureCode, report: worker.latestReport,
      reportSource: worker.latestReportSource, reportRevision: worker.latestReportRevision,
    } } : {}),
  };
  if (existing?.kind === 'chat' && existing.title === tab.title && existing.sessionId === tab.sessionId
    && existing.threadId === tab.threadId && existing.harnessId === tab.harnessId
    && existing.selectedModelId === tab.selectedModelId && existing.revealed === tab.revealed
    && existing.delegation?.roleName === worker.roleName
    && existing.workerOutcome?.liveness === tab.workerOutcome?.liveness
    && existing.workerOutcome?.failureCode === tab.workerOutcome?.failureCode
    && existing.workerOutcome?.report === tab.workerOutcome?.report
    && existing.workerOutcome?.reportSource === tab.workerOutcome?.reportSource
    && existing.workerOutcome?.reportRevision === tab.workerOutcome?.reportRevision) {
    return activate ? revealTab(state, existing.id) : state;
  }
  const updated = {
    ...state,
    tabs: existing ? state.tabs.map((item) => item.id === existing.id ? tab : item) : [...state.tabs, tab],
  };
  return activate ? revealTab(updated, tab.id) : updated;
}

/** Preserve the placeholder's tab identity, reveal state, and split placement. */
export function bindWorkerChatTab(
  state: WorkspaceTabsState,
  worker: WorkerView,
  binding: { id: string; threadId: string; harnessId: string; selectedModelId: string | null },
): WorkspaceTabsState {
  const placeholder = state.tabs.find((tab) => (tab.kind === 'chat' || tab.kind === 'terminal')
    && tab.delegation?.workerId === worker.id);
  const bound = state.tabs.find((tab) => tab.kind === 'chat' && tab.sessionId === binding.id);
  if (bound && placeholder && bound.id !== placeholder.id) {
    state = { ...state,
      tabs: state.tabs.filter((tab) => tab.id !== bound.id).map((tab) => tab.id === placeholder.id ? {
        ...tab, title: bound.title, revealed: placeholder.revealed || bound.revealed,
        pinned: placeholder.pinned || bound.pinned,
        unpinnedIndex: placeholder.pinned ? placeholder.unpinnedIndex : bound.unpinnedIndex,
      } : tab),
      activeId: state.activeId === bound.id ? placeholder.id : state.activeId,
    };
  }
  if (placeholder || bound) return openWorkerChatTab(state, {
    ...worker, conversationId: binding.id, harnessId: binding.harnessId, modelId: binding.selectedModelId,
  }, binding.threadId, false);
  return openStoredChatTab(state, {
    ...binding, title: worker.title, delegation: { workerId: worker.id, roleName: worker.roleName },
  }, { activate: false });
}
