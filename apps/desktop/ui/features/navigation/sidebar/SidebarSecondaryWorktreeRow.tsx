import { GitBranch } from 'lucide-react';
import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { worktreeDisplayName } from '../../../entities/workspace/model/worktree-name.js';
import { LoopWorkspacePausedAction, LoopWorkspaceSidebarMark } from '../../loops/public.js';
import type { RunView } from '../../orchestration/model/contracts.js';
import { deriveWorktreeStatus, workerItems } from './model/worktree-activity.js';
import { SidebarStatusIcon } from './SidebarStatusIcon.js';

/** Secondary worktrees keep their normal workspace target and a separate paused-Run target. */
export function SidebarSecondaryWorktreeRow({thread, run, threadAgents = [], onNavigate, onOpenLoopRun}: {
  thread: Thread;
  run: RunView | undefined;
  threadAgents?: string[];
  onNavigate: (target: string) => void;
  onOpenLoopRun?: (loopId: string, runId: string) => void;
}): React.JSX.Element {
  const workers = workerItems(run, threadAgents);
  const status = deriveWorktreeStatus(run, thread, workers);
  return <div className="group flex items-end gap-1 rounded-sm interactive-surface">
    <button type="button" onClick={() => onNavigate(`thread:${thread.id}`)}
      className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-sm py-1 pl-2.5 pr-2 text-left text-[11.5px] text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <div className="flex min-w-0 items-center gap-1.5">
        <LoopWorkspaceSidebarMark thread={thread} />
        <GitBranch className="size-3 shrink-0 text-muted-foreground group-hover:text-foreground" />
        <span className="truncate">{worktreeDisplayName(thread)}</span>
      </div>
      <span className="flex size-5 shrink-0 items-center justify-center">
        {(workers.length > 0 || Boolean(run || thread.activity || thread.queued)) && <SidebarStatusIcon status={status} focusable={false} />}
      </span>
    </button>
    <LoopWorkspacePausedAction thread={thread} onOpenLoopRun={onOpenLoopRun} />
  </div>;
}
