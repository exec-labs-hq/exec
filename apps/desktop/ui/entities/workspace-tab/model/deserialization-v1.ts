import type { WorkspaceTabsState } from './state.js';
import type { GoalTabView, TerminalLaunch, TerminalWorkerOutcome } from './types.js';
import type { SerializedWorkspaceTabsState } from './serialization-types.js';

function deserializeDelegation(value: unknown): { workerId: string; roleName: string } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Partial<{ workerId: unknown; roleName: unknown }>;
  if (
    typeof candidate.workerId !== 'string' || candidate.workerId.length === 0
    || typeof candidate.roleName !== 'string' || candidate.roleName.length === 0
  ) return undefined;
  return { workerId: candidate.workerId, roleName: candidate.roleName };
}

function deserializeWorkerOutcome(value: unknown): TerminalWorkerOutcome | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Partial<TerminalWorkerOutcome>;
  const liveness = candidate.liveness;
  if (!isTerminalWorkerLiveness(liveness)) {
    return undefined;
  }
  if (candidate.failureCode !== null && typeof candidate.failureCode !== 'string') return undefined;
  if (candidate.report !== null && typeof candidate.report !== 'string') return undefined;
  if (candidate.reportSource !== undefined && candidate.reportSource !== null && candidate.reportSource !== 'explicit' && candidate.reportSource !== 'fallback') return undefined;
  if (candidate.reportRevision !== undefined && candidate.reportRevision !== null && (!Number.isInteger(candidate.reportRevision) || candidate.reportRevision < 1)) return undefined;
  return {
    liveness,
    failureCode: candidate.failureCode ?? null,
    report: candidate.report ?? null,
    ...(candidate.reportSource ? { reportSource: candidate.reportSource } : {}),
    ...(candidate.reportRevision ? { reportRevision: candidate.reportRevision } : {}),
  };
}

function isTerminalWorkerLiveness(value: unknown): value is TerminalWorkerOutcome['liveness'] {
  return typeof value === 'string'
    && ['queued', 'starting', 'working', 'waiting_for_children', 'needs_parent', 'quiet', 'ready', 'stopping', 'stopped', 'failed'].includes(value);
}

function isGoalTabView(value: unknown): value is GoalTabView {
  return value === 'runs' || value === 'plan' || value === 'changes';
}

export function deserializeWorkspaceTabs(raw: string): WorkspaceTabsState | null {
  try {
    const parsed = JSON.parse(raw) as Partial<SerializedWorkspaceTabsState>;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.tabs)) return null;
    const tabs: WorkspaceTabsState['tabs'] = [];
    for (const item of parsed.tabs) {
      if (!item.id || !item.kind || !item.title) continue;
      switch (item.kind) {
        case 'chat': {
          const delegation = deserializeDelegation(item.delegation);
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
            ...(delegation ? { delegation } : {}),
          });
          break;
        }
        case 'terminal': {
          if (!item.slotId || !item.threadId || item.cwd === undefined || !item.launch) continue;
          const pausedByArchive = item.pausedByArchive === true;
          const launch: TerminalLaunch = item.launch.kind === 'agent-session' && !pausedByArchive
            ? { kind: 'shell' }
            : item.launch;
          const delegation = deserializeDelegation(item.delegation);
          const workerOutcome = deserializeWorkerOutcome(item.workerOutcome);
          tabs.push({
            id: item.id,
            kind: 'terminal',
            title: item.launch.kind === 'agent-session' && !pausedByArchive ? 'Terminal' : item.title,
            pinned: item.pinned,
            unpinnedIndex: item.unpinnedIndex,
            slotId: item.slotId,
            threadId: item.threadId,
            cwd: item.cwd,
            launch,
            ...(pausedByArchive ? { pausedByArchive: true as const } : {}),
            ...(workerOutcome ? { workerOutcome } : {}),
            ...(delegation ? { delegation } : {}),
          });
          break;
        }
        case 'goal':
          if (
            typeof item.goalId !== 'string'
            || item.goalId.length === 0
            || (item.planId !== null && typeof item.planId !== 'string')
            || !isGoalTabView(item.view)
          ) continue;
          tabs.push({
            id: item.id,
            kind: 'goal',
            title: item.title,
            pinned: item.pinned,
            unpinnedIndex: item.unpinnedIndex,
            goalId: item.goalId,
            planId: item.planId,
            // A persisted Plan subview has no screen after Plan retirement.
            // Keep the Goal tab and its identity, but open the durable Activity view.
            view: item.view === 'plan' ? 'runs' : item.view,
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
