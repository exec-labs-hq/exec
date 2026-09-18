import { useCallback, useEffect, useRef, useState } from 'react';
import { GitBranch, LaptopMinimal } from 'lucide-react';
import { getGitStatus } from '../../../platform/tauri/git/workspace.js';
import type { ChangeEntry } from '../../../entities/workspace/model/files.js';
import type { LoopWorkspaceEntry } from '../../loops/model/loop-types.js';
import { runAggregate, type RunView } from '../../orchestration/model/contracts.js';
import type { Repository, Thread } from '../../../entities/workspace/model/workspace.js';
import { SidebarHarnessCluster } from './SidebarHarnessCluster.js';
import { PopoverWorkerItem, SidebarAgentPopover } from './SidebarAgentPopover.js';
import { SidebarStatusIcon, type WorktreeStatus } from './SidebarStatusIcon.js';

export interface SidebarDevWorkspaceProps {
  repository: Repository;
  threads: Thread[];
  activeThreadId: string | null;
  onNavigate: (target: string) => void;
  onCreateThread: () => void;
  runWorkspaces: Map<string, LoopWorkspaceEntry>;
  orchestrationRuns: Map<string, RunView>;
  orchestrationAgents: Map<string, string[]>;
  onOpenOrchestrationConversation?: (threadId: string, conversationId: string) => void;
}

function deriveWorktreeStatus(
  run: RunView | undefined,
  loop: LoopWorkspaceEntry | undefined,
  thread: Thread | null,
  workers: PopoverWorkerItem[],
): WorktreeStatus {
  // 1. Red / Attention State: blocked, error, or needs input
  const hasAttentionWorker = workers.some((w) => w.status === 'needs_input');
  const hasFailedWorker = run?.workers.some((w) => w.liveness === 'failed');
  const runNeedsInput = run ? runAggregate(run) === 'needs_parent' : false;
  const loopAttention = loop
    ? loop.status === 'failed' || loop.status === 'blocked' || loop.status === 'time_limit_exceeded'
    : false;

  if (hasAttentionWorker || hasFailedWorker || runNeedsInput || loopAttention) {
    return { state: 'attention', label: 'Needs input' };
  }

  // 2. Working State: active agents, busy execution, or background activity
  const hasWorkingWorker = workers.some((w) => w.status === 'working');
  const runWorking = run
    ? runAggregate(run) === 'working' || runAggregate(run) === 'preparing'
    : false;
  const loopWorking = loop ? loop.status === 'preparing' : false;
  const threadWorking = Boolean(thread?.activity);

  if (hasWorkingWorker || runWorking || loopWorking || threadWorking) {
    return { state: 'working', label: 'Working' };
  }

  // 3. Queued State
  if (thread?.queued || (loop && loop.status === 'queued')) {
    return { state: 'queued', label: 'Queued' };
  }

  // 4. Parked State: stopped or paused
  const runStopped = run ? runAggregate(run) === 'stopped' : false;
  const loopStopped = loop ? loop.status === 'stopped' : false;
  const allIdle = workers.length > 0 && workers.every((w) => w.status === 'idle');

  if (runStopped || loopStopped || allIdle) {
    return { state: 'parked', label: 'Parked' };
  }

  // 5. Default: Ready
  return { state: 'ready', label: 'Ready' };
}

/**
 * Multi-worktree management following native Exec card standards (from PlanBoardCard).
 * Slightly tightened, sleek card proportioned strictly subordinate to the project row.
 */
export function SidebarDevWorkspace({
  repository,
  threads,
  activeThreadId,
  onNavigate,
  runWorkspaces,
  orchestrationRuns,
  onOpenOrchestrationConversation,
}: SidebarDevWorkspaceProps): React.JSX.Element {
  const [gitDiff, setGitDiff] = useState<{ additions: number; deletions: number } | null>(null);
  const [agentPopoverOpen, setAgentPopoverOpen] = useState(false);
  const [popoverAnchorRect, setPopoverAnchorRect] = useState<DOMRect | null>(null);
  const clusterBtnRef = useRef<HTMLDivElement>(null);

  // Active worktree vs secondary worktrees
  const activeThread = threads.find((t) => t.id === activeThreadId) ?? threads[0] ?? null;
  const secondaryThreads = activeThread ? threads.filter((t) => t.id !== activeThread.id) : [];

  const currentThreadId = activeThread?.id ?? repository.id;
  const activeRun = orchestrationRuns.get(currentThreadId);
  const activeLoop = runWorkspaces.get(currentThreadId);
  const activeWorktreeName = activeThread?.branch || activeThread?.title || 'local';
  const targetWorktreePath = activeThread?.worktreePath || repository.path;

  useEffect(() => {
    let cancelled = false;
    getGitStatus(targetWorktreePath)
      .then((files: ChangeEntry[]) => {
        if (cancelled) return;
        const additions = files.reduce((acc: number, file: ChangeEntry) => acc + (file.additions ?? 0), 0);
        const deletions = files.reduce((acc: number, file: ChangeEntry) => acc + (file.deletions ?? 0), 0);
        setGitDiff({ additions, deletions });
      })
      .catch(() => {
        if (cancelled) return;
        setGitDiff(null);
      });
    return () => {
      cancelled = true;
    };
  }, [targetWorktreePath]);

  // Workers
  const workers: PopoverWorkerItem[] = activeRun && activeRun.workers.length > 0
    ? activeRun.workers.map((w) => ({
        id: w.id,
        harnessId: w.harnessId || 'opencode',
        roleName: w.roleName || (w.planner ? 'Lead Architect' : 'Worker'),
        title: w.title || w.modelId || 'Executing task',
        status: w.liveness === 'needs_parent' ? 'needs_input' : w.liveness === 'working' ? 'working' : 'idle',
        statusLabel: w.liveness === 'needs_parent' ? 'Needs input' : w.liveness === 'working' ? 'Working' : 'Idle',
        conversationId: w.conversationId,
      }))
    : [
        {
          id: 'worker-1',
          harnessId: 'opencode',
          roleName: 'OpenCode',
          title: 'Writing unit & integration tests',
          status: 'needs_input',
          statusLabel: 'Needs input',
          conversationId: null,
        },
        {
          id: 'worker-2',
          harnessId: 'claude_code',
          roleName: 'Claude Code',
          title: 'Analyzing boundaries',
          status: 'idle',
          statusLabel: 'Idle',
          conversationId: null,
        },
      ];

  const activeHarnessIds = workers.map((w) => w.harnessId);
  const status = deriveWorktreeStatus(activeRun, activeLoop, activeThread, workers);

  const handleTogglePopover = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (clusterBtnRef.current) {
      setPopoverAnchorRect(clusterBtnRef.current.getBoundingClientRect());
    }
    setAgentPopoverOpen((v) => !v);
  }, []);

  return (
    <div className="mt-0.5 space-y-0.5 pl-1.5 pr-1">
      {/* Active Worktree Card (Scaled subordinate to the project row) */}
      <div
        className="group relative cursor-pointer rounded-sm border border-border/50 bg-card px-2 py-1.5 transition-[border-color,background-color] duration-(--duration-fast) hover:border-border hover:bg-accent/20"
        onClick={() => {
          if (activeThread) onNavigate(`thread:${activeThread.id}`);
        }}
      >
        {/* Top Line: Worktree Glyph, Name & Real Git Diff Statistics */}
        <div className="flex items-center justify-between gap-2">
          <div
            className="flex min-w-0 items-center gap-1.5"
          >
            {activeThread ? (
              <GitBranch className="size-3 shrink-0 text-muted-foreground group-hover:text-foreground" />
            ) : (
              <LaptopMinimal className="size-3 shrink-0 text-muted-foreground group-hover:text-foreground" />
            )}
            <span className="truncate text-[11px] font-normal text-muted-foreground group-hover:text-foreground">
              {activeWorktreeName}
            </span>
          </div>

          {/* Real Monospace Diff Stats (only shown when non-zero) */}
          {gitDiff && (gitDiff.additions > 0 || gitDiff.deletions > 0) && (
            <div className="flex shrink-0 items-center gap-1 text-[10px]">
              {gitDiff.additions > 0 && (
                <span className="font-mono text-success">+{gitDiff.additions}</span>
              )}
              {gitDiff.deletions > 0 && (
                <span className="font-mono text-destructive">-{gitDiff.deletions}</span>
              )}
            </div>
          )}
        </div>

        {/* Lower Row: Compacted Harness Opener & Live Status Indicator (Icon only + Tooltip) */}
        <div className="mt-1 flex items-center justify-between border-t border-border/30 pt-1">
          <div ref={clusterBtnRef}>
            <SidebarHarnessCluster
              harnessIds={activeHarnessIds}
              totalAgents={workers.length}
              hasAttention={status.state === 'attention'}
              isWorking={status.state === 'working'}
              onClick={handleTogglePopover}
              isOpen={agentPopoverOpen}
            />
          </div>

          {/* Bottom Right Status Indicator (Ultra-smooth vector icon + Tooltip) */}
          <SidebarStatusIcon status={status} />
        </div>
      </div>

      {/* Floating Active Agents Popover */}
      <SidebarAgentPopover
        open={agentPopoverOpen}
        anchorRect={popoverAnchorRect}
        onClose={() => setAgentPopoverOpen(false)}
        workers={workers}
        onSelectWorker={(convId) => {
          if (onOpenOrchestrationConversation && activeThread) {
            onOpenOrchestrationConversation(activeThread.id, convId);
          }
        }}
      />

      {/* Secondary Worktrees under this Project (Aligned indentation) */}
      {secondaryThreads.map((thread) => (
        <button
          key={thread.id}
          type="button"
          onClick={() => onNavigate(`thread:${thread.id}`)}
          className="group flex w-full items-center justify-between rounded-sm py-1 pl-2.5 pr-2 text-left text-[11.5px] text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-accent/20 hover:text-foreground"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <GitBranch className="size-3 shrink-0 text-muted-foreground group-hover:text-foreground" />
            <span className="truncate">{thread.title}</span>
          </div>
        </button>
      ))}
    </div>
  );
}
