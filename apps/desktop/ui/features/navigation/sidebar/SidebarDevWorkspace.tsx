import { useCallback, useEffect, useRef, useState } from 'react';
import { GitBranch } from 'lucide-react';
import { getGitStatus } from '../../../platform/tauri/git/workspace.js';
import type { ChangeEntry } from '../../../entities/workspace/model/files.js';
import type { RunView } from '../../orchestration/model/contracts.js';
import type {
  Repository,
  Thread,
} from '../../../entities/workspace/model/workspace.js';
import { worktreeDisplayName } from '../../../entities/workspace/model/worktree-name.js';
import {
  deriveWorktreeStatus,
  formatDiffCount,
  workerItems,
} from './model/worktree-activity.js';
import { SidebarHarnessCluster } from './SidebarHarnessCluster.js';
import { SidebarAgentPopover } from './SidebarAgentPopover.js';
import { SidebarArchiveButton } from './SidebarArchiveButton.js';
import { SidebarStatusIcon } from './SidebarStatusIcon.js';

export interface SidebarDevWorkspaceProps {
  repository: Repository;
  threads: Thread[];
  activeThreadId: string | null;
  onNavigate: (target: string) => void;
  onCreateThread: () => void;
  onRemoveThread?: (threadId: string) => void;
  orchestrationRuns: Map<string, RunView>;
  orchestrationAgents: Map<string, string[]>;
  onOpenOrchestrationConversation?: (
    threadId: string,
    conversationId: string,
  ) => void;
  initialGitDiff?: { additions: number; deletions: number } | null;
}

/**
 * Multi-worktree management following native Exec card standards.
 * Slightly tightened, sleek card proportioned strictly subordinate to the project row.
 */
export function SidebarDevWorkspace({
  repository,
  threads,
  activeThreadId,
  onNavigate,
  onRemoveThread,
  orchestrationRuns,
  orchestrationAgents,
  onOpenOrchestrationConversation,
  initialGitDiff,
}: SidebarDevWorkspaceProps): React.JSX.Element {
  const [gitDiff, setGitDiff] = useState<{
    additions: number;
    deletions: number;
  } | null>(initialGitDiff ?? null);
  const [agentPopoverOpen, setAgentPopoverOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [popoverAnchorRect, setPopoverAnchorRect] = useState<DOMRect | null>(
    null,
  );
  const clusterBtnRef = useRef<HTMLDivElement>(null);

  // Active worktree vs secondary worktrees
  const activeThread =
    threads.find((t) => t.id === activeThreadId) ?? threads[0] ?? null;
  const secondaryThreads = activeThread
    ? threads.filter((t) => t.id !== activeThread.id)
    : [];
  const visibleSecondaryThreads = showAll
    ? secondaryThreads
    : secondaryThreads.slice(0, 4);

  const currentThreadId = activeThread?.id ?? '';
  const activeRun = orchestrationRuns.get(currentThreadId);
  const activeWorktreeName = activeThread
    ? worktreeDisplayName(activeThread)
    : 'local';
  const targetWorktreePath = activeThread?.worktreePath;

  useEffect(() => {
    setAgentPopoverOpen(false);
    setPopoverAnchorRect(null);
    if (!activeThread) setShowAll(false);
  }, [activeThread?.id]);

  useEffect(() => {
    if (initialGitDiff !== undefined) {
      setGitDiff(initialGitDiff);
      return;
    }
    if (!targetWorktreePath) {
      setGitDiff(null);
      return;
    }
    setGitDiff(null);
    let cancelled = false;
    getGitStatus(targetWorktreePath)
      .then((files: ChangeEntry[]) => {
        if (cancelled) return;
        const additions = files.reduce(
          (acc: number, file: ChangeEntry) => acc + (file.additions ?? 0),
          0,
        );
        const deletions = files.reduce(
          (acc: number, file: ChangeEntry) => acc + (file.deletions ?? 0),
          0,
        );
        setGitDiff({ additions, deletions });
      })
      .catch(() => {
        if (cancelled) return;
        setGitDiff(null);
      });
    return () => {
      cancelled = true;
    };
  }, [targetWorktreePath, initialGitDiff, activeThread?.id]);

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

  if (!activeThread) return <></>;
  const showActivity =
    workers.length > 0 ||
    Boolean(activeRun || activeThread.activity || activeThread.queued);
  const showDiff = Boolean(
    gitDiff && (gitDiff.additions > 0 || gitDiff.deletions > 0),
  );
  const canArchive =
    activeThread.id === activeThreadId && Boolean(onRemoveThread);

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
            <GitBranch className="size-3 shrink-0 text-muted-foreground group-hover:text-foreground" />
            <span className="truncate text-[11px] font-normal text-muted-foreground group-hover:text-foreground">
              {activeWorktreeName}
            </span>
          </div>

          {/* Top Right Live Status Indicator (Ultra-smooth vector icon + Tooltip) */}
          <div className="flex size-5 shrink-0 items-center justify-center">
            {showActivity && <SidebarStatusIcon status={status} />}
          </div>
        </div>

        {/* Lower Row: All-Session Harness Opener (Left) & Git Diff Stats (Right) */}
        {(workers.length > 0 || showDiff || canArchive) && (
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
              <span />
            )}

            {/* Bottom Right: Real Monospace Diff Stats (formatted with 'k' notation for large diffs) */}
            <div className="flex shrink-0 items-center gap-1.5">
              {gitDiff && (gitDiff.additions > 0 || gitDiff.deletions > 0) && (
                <div
                  className="flex shrink-0 items-center gap-1 text-[10px]"
                  title={`+${gitDiff.additions.toLocaleString()} -${gitDiff.deletions.toLocaleString()} lines`}
                >
                  {gitDiff.additions > 0 && (
                    <span className="font-mono text-success">
                      +{formatDiffCount(gitDiff.additions)}
                    </span>
                  )}
                  {gitDiff.deletions > 0 && (
                    <span className="font-mono text-destructive">
                      -{formatDiffCount(gitDiff.deletions)}
                    </span>
                  )}
                </div>
              )}
              {activeThread &&
                activeThread.id === activeThreadId &&
                onRemoveThread && (
                  <SidebarArchiveButton
                    key={activeThread.id}
                    thread={activeThread}
                    onArchive={onRemoveThread}
                  />
                )}
            </div>
          </div>
        )}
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
      {visibleSecondaryThreads.map((thread) => (
        <SecondaryWorktreeRow
          key={thread.id}
          thread={thread}
          run={orchestrationRuns.get(thread.id)}
          threadAgents={orchestrationAgents.get(thread.id) ?? []}
          onNavigate={onNavigate}
        />
      ))}
      {secondaryThreads.length > 4 && (
        <button
          type="button"
          aria-expanded={showAll}
          className="w-full rounded-sm py-1 pl-2.5 text-left text-[11.5px] text-muted-foreground hover:bg-accent/20 hover:text-foreground"
          onClick={() => setShowAll((current) => !current)}
        >
          {showAll ? 'Show less' : `Show more (${secondaryThreads.length - 4})`}
        </button>
      )}
    </div>
  );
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
    <div className="group flex items-end gap-1 rounded-sm hover:bg-accent/20">
      <button
        type="button"
        onClick={() => onNavigate(`thread:${thread.id}`)}
        className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-sm py-1 pl-2.5 pr-2 text-left text-[11.5px] text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <GitBranch className="size-3 shrink-0 text-muted-foreground group-hover:text-foreground" />
          <span className="truncate">{worktreeDisplayName(thread)}</span>
        </div>
        <span className="flex size-5 shrink-0 items-center justify-center">
          {(workers.length > 0 ||
            Boolean(run || thread.activity || thread.queued)) && (
            <SidebarStatusIcon status={status} focusable={false} />
          )}
        </span>
      </button>
    </div>
  );
}
