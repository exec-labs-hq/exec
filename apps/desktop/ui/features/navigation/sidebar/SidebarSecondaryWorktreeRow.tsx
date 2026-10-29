import { GitBranch } from 'lucide-react';
import type { Thread } from '../../../entities/workspace/model/workspace.js';
import { worktreeDisplayName } from '../../../entities/workspace/model/worktree-name.js';
import { LoopWorkspacePausedAction, LoopWorkspaceSidebarMark } from '../../loops/public.js';
import { worktreeIcon } from './model/worktree-icon.js';
import { SidebarStatusIcon } from './SidebarStatusIcon.js';
import { useThreadSessions } from './useThreadSessions.js';

/** Secondary worktrees keep their normal workspace target and a separate paused-Run target. */
export function SidebarSecondaryWorktreeRow({thread, onNavigate, onOpenLoopRun}: {
  thread: Thread;
  onNavigate: (target: string) => void;
  onOpenLoopRun?: (loopId: string, runId: string) => void;
}): React.JSX.Element {
  const status = worktreeIcon(useThreadSessions(thread.id).counts);
  return <div className="group flex items-end gap-1 rounded-sm interactive-surface">
    <button type="button" onClick={() => onNavigate(`thread:${thread.id}`)}
      className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-sm py-1 pl-2.5 pr-2 text-left text-[11.5px] text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <LoopWorkspaceSidebarMark thread={thread} />
        <GitBranch className="size-3 shrink-0 text-muted-foreground group-hover:text-foreground" />
        <span className="truncate">{worktreeDisplayName(thread)}</span>
      </div>
      <span className="flex size-5 shrink-0 items-center justify-center">
        {status && <SidebarStatusIcon status={status} focusable={false} />}
      </span>
    </button>
    <LoopWorkspacePausedAction thread={thread} onOpenLoopRun={onOpenLoopRun} />
  </div>;
}
