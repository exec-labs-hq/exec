import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import type { ComposerOperationStatus, OperationAction } from '../../../../features/conversations/public.js';
import type { DocumentAgent, DocumentAgentPhase } from '../../../../features/workspace/public.js';

const phaseLabels: Record<DocumentAgentPhase, string> = {
  saving: 'Saving document', starting: 'Starting agent', running: 'Running',
  waiting: 'Needs your answer', updating: 'Updating document',
  verifying: 'Checking document', settling: 'Finishing', blocked: 'Needs attention',
};

/** Every tab a pane is showing, so a document in a split pane counts as visible. */
export function visibleWorkspaceTabIds({ hasWorkspaceSplit, primaryWorkspaceTab, splitWorkspaceTab, activeId }: {
  hasWorkspaceSplit: boolean;
  primaryWorkspaceTab: { id: string } | null;
  splitWorkspaceTab: { id: string } | null;
  activeId: string | null;
}): ReadonlySet<string> {
  const ids = hasWorkspaceSplit ? [primaryWorkspaceTab?.id, splitWorkspaceTab?.id] : [activeId];
  return new Set(ids.filter((id): id is string => typeof id === 'string'));
}

/** The operation follows its worktree, independently of the focused chat or tab. */
export function documentComposerStatus({ agent, tabs, threadId, targetTabId, visibleTabIds, onOpen, onOpenAgentSettings, onRestorePrompt }: {
  agent: DocumentAgent;
  tabs: readonly WorkspaceTab[];
  threadId: string | null;
  targetTabId: string | null;
  visibleTabIds: ReadonlySet<string>;
  onOpen: (tabId: string) => void;
  onOpenAgentSettings: () => void;
  /** Puts a sent prompt back in the prompt box so it can be edited and sent again. */
  onRestorePrompt: (instruction: string) => void;
}): ComposerOperationStatus | null {
  const { run, results, notice } = agent.state;
  const eligible = tabs.filter((tab) => tab.kind === 'markdown' && tab.threadId === threadId);
  if (run && run.threadId === threadId) {
    const actions: OperationAction[] = visibleTabIds.has(run.tabId) ? [] : [{ kind: 'open', label: 'Open document', onClick: () => onOpen(run.tabId) }];
    if (run.recovery) {
      actions.push({ kind: 'retry', label: run.recovery.retryLabel, onClick: run.recovery.onRetry });
      if (run.recovery.onKeepAgentText) actions.push({ kind: 'keep', label: 'Keep agent text', onClick: run.recovery.onKeepAgentText });
    }
    return {
      documentTitle: eligible.find((tab) => tab.id === run.tabId)?.title ?? run.documentTitle,
      label: phaseLabels[run.phase], detail: run.recovery?.message ?? null,
      activities: run.activities,
      state: run.phase === 'blocked' ? 'failed' : 'working',
      actions, decision: run.phase === 'waiting' ? run.decisions[0] ?? null : null, onRespond: agent.respond,
    };
  }
  const result = targetTabId ? results[targetTabId] : eligible
    .map((tab) => results[tab.id]).filter((item) => item !== undefined)
    .sort((a, b) => b.completedAt - a.completedAt)[0];
  const tab = eligible.find((item) => item.id === result?.tabId);
  if (!result || !tab) return null;
  const actions: OperationAction[] = visibleTabIds.has(result.tabId) ? [] : [{ kind: 'open', label: 'Open document', onClick: () => onOpen(result.tabId) }];
  if (!run) {
    if (result.status === 'failed' || result.status === 'stopped' || result.status === 'unchanged') {
      actions.push({ kind: 'retry', label: 'Try again', onClick: () => {
        const request = agent.reclaim(result.tabId);
        if (request) onRestorePrompt(request.instruction);
      } });
    }
    if (result.status === 'failed') actions.push({ kind: 'settings', label: 'Agent settings', onClick: onOpenAgentSettings });
    actions.push({ kind: 'close', label: 'Close', onClick: () => { agent.reclaim(result.tabId); } });
  }
  const completed = result.status === 'completed';
  return {
    documentTitle: tab.title, label: completed ? 'Completed' : result.status === 'unchanged' ? 'No changes' : result.status === 'failed' ? `${result.request.agentLabel} could not finish` : 'Stopped',
    detail: notice?.tabId === tab.id ? notice.message : result.message,
    activities: result.activities,
    state: completed ? 'completed' : result.status === 'failed' ? 'failed' : 'stopped',
    actions, decision: null, onRespond: agent.respond,
  };
}
