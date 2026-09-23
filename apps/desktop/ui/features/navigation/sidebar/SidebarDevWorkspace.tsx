import { useCallback, useEffect, useRef, useState } from 'react';
import { GitBranch, LaptopMinimal } from 'lucide-react';
import { getGitStatus } from '../../../platform/tauri/git/workspace.js';
import type { ChangeEntry } from '../../../entities/workspace/model/files.js';
import type { RunView } from '../../orchestration/model/contracts.js';
import type { Repository, Thread } from '../../../entities/workspace/model/workspace.js';
import { deriveWorktreeStatus, formatDiffCount, workerItems } from './model/worktree-activity.js';
import { SidebarHarnessCluster } from './SidebarHarnessCluster.js';
import { SidebarAgentPopover } from './SidebarAgentPopover.js';
import { SidebarStatusIcon, type WorktreeStatusState } from './SidebarStatusIcon.js';

export interface SidebarDevWorkspaceProps {
  repository: Repository;
  threads: Thread[];
  activeThreadId: string | null;
  onNavigate: (target: string) => void;
  onCreateThread: () => void;
  orchestrationRuns: Map<string, RunView>;
  orchestrationAgents: Map<string, string[]>;
  onOpenOrchestrationConversation?: (threadId: string, conversationId: string) => void;
  initialGitDiff?: { additions: number; deletions: number } | null;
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
  orchestrationRuns,
  orchestrationAgents,
  onOpenOrchestrationConversation,
  initialGitDiff,
}: SidebarDevWorkspaceProps): React.JSX.Element {
  const [gitDiff, setGitDiff] = useState<{ additions: number; deletions: number } | null>(initialGitDiff ?? null);
  const [agentPopoverOpen, setAgentPopoverOpen] = useState(false);
  const [popoverAnchorRect, setPopoverAnchorRect] = useState<DOMRect | null>(null);
  const clusterBtnRef = useRef<HTMLDivElement>(null);

  // Active worktree vs secondary worktrees
  const activeThread = threads.find((t) => t.id === activeThreadId) ?? threads[0] ?? null;
  const secondaryThreads = activeThread ? threads.filter((t) => t.id !== activeThread.id) : [];

  const currentThreadId = activeThread?.id ?? repository.id;
  const activeRun = orchestrationRuns.get(currentThreadId);
  const activeWorktreeName = activeThread?.branch || activeThread?.title || 'local';
  const targetWorktreePath = activeThread?.worktreePath || repository.path;

  useEffect(() => {
    if (initialGitDiff !== undefined) {
      setGitDiff(initialGitDiff);
      return;
    }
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
  }, [targetWorktreePath, initialGitDiff]);

  const threadAgents = orchestrationAgents.get(currentThreadId) ?? [];
  const workers = workerItems(activeRun, threadAgents);
  const activeHarnessIds = workers.map((worker) => worker.harnessId);
  const status = deriveWorktreeStatus(activeRun, activeThread, workers);

  const handleTogglePopover = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (clusterBtnRef.current) {
      setPopoverAnchorRect(clusterBtnRef.current.getBoundingClientRect());
    }
    setAgentPopoverOpen((v) => !v);
  }, []);

  return (
    <div className="mt-0.5 space-y-0.5 pl-1.5 pr-1">
      {/* Fixed design by @abd (design owner). Please check with him before changing layout, alignment, or icons. */}
      {/* Active Worktree Card (Scaled subordinate to the project row) */}
      <div
        className="group relative cursor-pointer rounded-sm border border-border/50 bg-card px-2 py-1.5 transition-[border-color,background-color] duration-(--duration-fast) hover:border-border hover:bg-accent/20"
        onClick={() => {
          if (activeThread) onNavigate(`thread:${activeThread.id}`);
        }}
      >
        {/* Top Line: Worktree Glyph, Name & Top-Right Status Indicator */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            {activeThread ? (
              <GitBranch className="size-3 shrink-0 text-muted-foreground group-hover:text-foreground" />
            ) : (
              <LaptopMinimal className="size-3 shrink-0 text-muted-foreground group-hover:text-foreground" />
            )}
            <span className="truncate text-[11px] font-normal text-muted-foreground group-hover:text-foreground">
              {activeWorktreeName}
            </span>
          </div>

          {/* Top Right Live Status Indicator (Ultra-smooth vector icon + Tooltip) */}
          <div className="flex shrink-0 items-center">
            <SidebarStatusIcon status={status} />
          </div>
        </div>

        {/* Lower Row: All-Session Harness Opener (Left) & Git Diff Stats (Right) */}
        <div className="mt-1 flex items-center justify-between border-t border-border/30 pt-1">
          {/* Left: Harness cluster or empty indicator */}
          {workers.length > 0 ? (
            <div ref={clusterBtnRef}>
              <SidebarHarnessCluster
                harnessIds={activeHarnessIds}
                totalAgents={workers.length}
                onClick={handleTogglePopover}
                isOpen={agentPopoverOpen}
              />
            </div>
          ) : (
            <span className="text-[10.5px] text-muted-foreground">No active sessions</span>
          )}

          {/* Bottom Right: Real Monospace Diff Stats (formatted with 'k' notation for large diffs) */}
          {gitDiff && (gitDiff.additions > 0 || gitDiff.deletions > 0) && (
            <div
              className="flex shrink-0 items-center gap-1 text-[10px]"
              title={`+${gitDiff.additions.toLocaleString()} -${gitDiff.deletions.toLocaleString()} lines`}
            >
              {gitDiff.additions > 0 && (
                <span className="font-mono text-success">+{formatDiffCount(gitDiff.additions)}</span>
              )}
              {gitDiff.deletions > 0 && (
                <span className="font-mono text-destructive">-{formatDiffCount(gitDiff.deletions)}</span>
              )}
            </div>
          )}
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
        <SecondaryWorktreeRow
          key={thread.id}
          thread={thread}
          run={orchestrationRuns.get(thread.id)}
          threadAgents={orchestrationAgents.get(thread.id) ?? []}
          onNavigate={onNavigate}
        />
      ))}
    </div>
  );
}

function statusDotTone(state: WorktreeStatusState): string {
  switch (state) {
    case 'attention': return 'bg-warning';
    case 'working': return 'bg-primary';
    case 'queued': return 'bg-muted-foreground';
    case 'parked': return 'bg-muted-foreground';
    case 'ready': return 'bg-success';
  }
}

/**
 * A worktree that is not the active one still runs workers, and the person
 * deciding where to look needs that from the row itself.
 */
function SecondaryWorktreeRow({
  thread,
  run,
  threadAgents = [],
  onNavigate,
}: {
  thread: Thread;
  run: RunView | undefined;
  threadAgents?: string[];
  onNavigate: (target: string) => void;
}): React.JSX.Element {
  const workers = workerItems(run, threadAgents);
  const status = deriveWorktreeStatus(run, thread, workers);
  return (
    <button
      type="button"
      onClick={() => onNavigate(`thread:${thread.id}`)}
      className="group flex w-full items-center justify-between gap-2 rounded-sm py-1 pl-2.5 pr-2 text-left text-[11.5px] text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-accent/20 hover:text-foreground"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <GitBranch className="size-3 shrink-0 text-muted-foreground group-hover:text-foreground" />
        <span className="truncate">{thread.title}</span>
      </div>
      {status.state !== 'ready' && (
        // A dot, not the status icon: a focusable control must not nest inside
        // this row's own button.
        <span className="flex shrink-0 items-center gap-1 text-[10px] text-muted-foreground">
          {workers.length > 0 && <span>{workers.length}</span>}
          <span aria-hidden="true" className={`size-1.5 rounded-full ${statusDotTone(status.state)}`} />
          <span className="sr-only">{status.label}</span>
        </span>
      )}
    </button>
  );
}
