import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useState } from 'react';
import { ActivityCard } from '../../orchestration/public.js';
import {
  ChevronDownGlyph,
  ChevronRightGlyph,
  FolderGlyph,
  FolderOpenGlyph,
  ForgetGlyph,
  NewGlyph,
} from '../../../components/icons/index.js';
import type { RunView } from '../../orchestration/model/contracts.js';
import type { Repository, Thread } from '../../../entities/workspace/model/workspace.js';
import { SidebarDevWorkspace } from './SidebarDevWorkspace.js';
import { SidebarEmptyActionSlot } from './SidebarEmptyActionSlot.js';

/** A Project disclosure row and its dev workspace. */
export function SidebarRepositoryGroup({
  repository,
  threads,
  activeThreadId,
  onNavigate,
  onCreateThread,
  onRemoveThread,
  onDeleteRepository,
  orchestrationRuns,
  orchestrationAgents,
  onOpenLoopRun,
  onOpenOrchestrationConversation,
}: {
  repository: Repository;
  threads: Thread[];
  activeThreadId: string | null;
  onNavigate: (target: string) => void;
  onCreateThread: () => void;
  onRemoveThread: (threadId: string) => void;
  onDeleteRepository: () => void;
  orchestrationRuns: Map<string, RunView>;
  orchestrationAgents: Map<string, string[]>;
  onOpenLoopRun?: (loopId: string, runId: string) => void;
  onOpenOrchestrationConversation?: (threadId: string, conversationId: string) => void;
}): React.JSX.Element {
  const [collapsed, setCollapsed] = useState(true);

  return (
    <div className="mb-0.5">
      <div className="group/repo flex items-center gap-1.5 rounded-sm pl-1.5 pr-1.5 py-1 text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface has-[:focus-visible]:bg-overlay-hover hover:text-foreground">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none focus-visible:outline-2 focus-visible:outline-ring"
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${repository.name}`}
          onClick={() => setCollapsed((value) => !value)}
        >
          <Icon icon={collapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
          <Icon icon={collapsed ? FolderGlyph : FolderOpenGlyph} size="xsm" color="inherit" />
          <span className="truncate text-[13px] font-medium text-foreground">
            {repository.name}
          </span>
        </button>

        <div className="flex items-center opacity-0 transition-opacity group-hover/repo:opacity-100 focus-within:opacity-100">
          <Tooltip content="Delete" hasHoverIndication={false}>
            <button
              type="button"
              className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground interactive-surface hover:text-destructive"
              aria-label={`Delete ${repository.name}`}
              onClick={onDeleteRepository}
            >
              <Icon icon={ForgetGlyph} size="xsm" color="inherit" />
            </button>
          </Tooltip>
          <Tooltip content="New workspace" hasHoverIndication={false}>
            <button
              type="button"
              className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground interactive-surface hover:text-foreground"
              aria-label={`New workspace in ${repository.name}`}
              onClick={onCreateThread}
            >
              <Icon icon={NewGlyph} size="xsm" color="inherit" />
            </button>
          </Tooltip>
        </div>
      </div>

      {!collapsed && threads.length === 0 && (
        <div className="mt-1 pl-1.5 pr-1">
          <SidebarEmptyActionSlot
            title="New workspace"
            description="Create an isolated worktree"
            ariaLabel={`Create work tree in ${repository.name}`}
            onClick={onCreateThread}
          />
        </div>
      )}
      {!collapsed && threads.length > 0 && (
        <SidebarDevWorkspace
          repository={repository}
          threads={threads}
          activeThreadId={activeThreadId}
          onNavigate={onNavigate}
          onCreateThread={onCreateThread}
          onRemoveThread={onRemoveThread}
          orchestrationRuns={orchestrationRuns}
          orchestrationAgents={orchestrationAgents}
          onOpenLoopRun={onOpenLoopRun}
          onOpenOrchestrationConversation={onOpenOrchestrationConversation}
        />
      )}
    </div>
  );
}
