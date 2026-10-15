import { studioMediaPreviewSource } from '../../../../platform/tauri/studio/media.js';
import type { WorkspaceTab } from '../../../../entities/workspace-tab/model/state.js';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { ComposerOperationStatus, OperationAction } from '../../../../features/conversations/public.js';
import { EMPTY_TURN_ACTIVITY } from '../../../../features/conversations/transcript/agent-turn/public.js';
import type { CanvasAgent, CanvasAgentPhase } from '../../../../features/studio/public.js';

const phaseLabels: Record<CanvasAgentPhase, string> = {
  starting: 'Starting agent', reading: 'Reading canvas', designing: 'Designing',
  generating: 'Generating images', placing: 'Placing on canvas',
  waiting: 'Needs your answer', settling: 'Finishing', blocked: 'Needs attention',
};
const previewExtensions = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'] as const);
type PreviewExtension = typeof previewExtensions extends Set<infer T> ? T : never;

/** At most three previews, only for `<hash>.<ext>` entries the media scheme can serve. */
function previews(projectId: string, references: readonly string[]): { src: string; alt: string }[] {
  const out: { src: string; alt: string }[] = [];
  for (const reference of references) {
    const [hash = '', ext = ''] = reference.split('.');
    if (!previewExtensions.has(ext as PreviewExtension)) continue;
    const src = studioMediaPreviewSource(projectId, hash, ext as PreviewExtension);
    if (src) out.push({ src, alt: `Generated image ${out.length + 1}` });
    if (out.length === 3) break;
  }
  return out;
}
const presentation = { summaryMode: 'phase', progressLabel: 'Canvas progress' } as const;

/** The native run's progress follows its worktree and stays separate from activity text. */
export function canvasComposerStatus({ agent, tabs, threadId, targetTabId, visibleTabIds, onOpen, onOpenAgentSettings, onRestorePrompt }: {
  agent: CanvasAgent;
  tabs: readonly WorkspaceTab[];
  threadId: string | null;
  targetTabId: string | null;
  visibleTabIds: ReadonlySet<string>;
  onOpen: (tabId: string) => void;
  onOpenAgentSettings: () => void;
  onRestorePrompt: (instruction: string) => void;
}): ComposerOperationStatus | null {
  const { run, results, notice } = agent.state;
  const eligible = tabs.filter((tab): tab is CanvasWorkspaceTab => tab.kind === 'canvas' && tab.threadId === threadId);
  const show = (tabId: string): OperationAction[] => visibleTabIds.has(tabId) ? []
    : [{ kind: 'open', label: 'Show on canvas', onClick: () => onOpen(tabId) }];
  if (run?.threadId === threadId) {
    const actions = show(run.tabId);
    if (run.recovery) actions.push({ kind: 'retry', label: run.recovery.retryLabel, onClick: run.recovery.onRetry });
    const generation = run.phase === 'generating' ? run.generation : null;
    return {
      ...presentation,
      documentTitle: eligible.find((tab) => tab.id === run.tabId)?.title ?? run.title,
      label: generation ? `Generating images · ${generation.done} of ${generation.total} · ${generation.model}` : phaseLabels[run.phase],
      detail: run.recovery?.message ?? null, activities: run.activities,
      state: run.phase === 'blocked' ? 'failed' : 'working', actions,
      decision: run.phase === 'waiting' ? run.decisions[0] ?? null : null, onRespond: agent.respond,
    };
  }
  const matching = eligible.flatMap((tab) => {
    const result = results[tab.id];
    return result?.projectId === tab.projectId && result.tabId === tab.id && result.request.threadId === threadId ? [{ tab, result }] : [];
  });
  const picked = targetTabId ? matching.find(({ tab }) => tab.id === targetTabId)
    : matching.sort((a, b) => b.result.completedAt - a.result.completedAt)[0];
  const noticeTab = notice && eligible.find((tab) => tab.id === notice.tabId && tab.projectId === notice.projectId && tab.threadId === notice.threadId);
  if (!picked) {
    if (!noticeTab || (targetTabId && noticeTab.id !== targetTabId)) return null;
    return {
      ...presentation, documentTitle: noticeTab.title, label: 'Could not start', detail: notice!.message,
      activities: EMPTY_TURN_ACTIVITY, state: 'failed', decision: null, onRespond: agent.respond,
      actions: [...show(noticeTab.id), { kind: 'retry', label: 'Try again', onClick: () => {
        const request = agent.reclaim(noticeTab.id);
        if (request) onRestorePrompt(request.instruction);
      } }, { kind: 'settings', label: 'Agent settings', onClick: onOpenAgentSettings },
      { kind: 'close', label: 'Close', onClick: () => { agent.reclaim(noticeTab.id); } }],
    };
  }
  const { tab, result } = picked;
  const actions = result.undone ? [] : show(result.tabId);
  if (!run) {
    if (!result.undone) {
      const changed = result.summary.created + result.summary.updated + result.summary.deleted > 0 || result.summary.images.length > 0;
      if (changed) actions.push({ kind: 'undo', label: 'Undo run', onClick: () => {
        void agent.undoRun(result.projectId, result.runId).catch(() => undefined);
      } });
      actions.push({ kind: 'retry', label: 'Try again', onClick: () => {
        const request = agent.reclaim(result.tabId);
        if (request) onRestorePrompt(request.instruction);
      } });
      if (result.status === 'failed') actions.push({ kind: 'settings', label: 'Agent settings', onClick: onOpenAgentSettings });
    }
    actions.push({ kind: 'close', label: 'Close', onClick: () => { agent.reclaim(result.tabId); } });
  }
  const completed = result.status === 'completed';
  const references = completed && !result.undone ? result.summary.images : [];
  return {
    ...presentation, documentTitle: tab.title,
    label: result.undone ? 'Run undone' : completed ? 'Completed' : result.status === 'unchanged' ? 'No changes'
      : result.status === 'failed' ? `${result.request.agentLabel} could not finish` : 'Stopped',
    detail: result.undone ? null : noticeTab?.id === tab.id ? notice!.message : result.message,
    activities: result.activities, state: result.undone ? 'stopped' : completed ? 'completed' : result.status === 'failed' ? 'failed' : 'stopped',
    thumbnails: previews(result.projectId, references),
    actions, decision: null, onRespond: agent.respond,
  };
}
