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
import type { LoopWorkspaceEntry } from '../../loops/model/loop-types.js';
import type { RunView } from '../../orchestration/model/contracts.js';
import type { Repository, Thread } from '../../../entities/workspace/model/workspace.js';
import { SidebarDevWorkspace } from './SidebarDevWorkspace.js';

/** A Project disclosure row and its dev workspace. */
export function SidebarRepositoryGroup({
  repository,
  threads,
  activeThreadId,
  onNavigate,
  onCreateThread,
  onDeleteRepository,
  runWorkspaces,
  orchestrationRuns,
  orchestrationAgents,
  onOpenOrchestrationConversation,
}: {
  repository: Repository;
  threads: Thread[];
  activeThreadId: string | null;
  onNavigate: (target: string) => void;
  onCreateThread: () => void;
  onRemoveThread: (threadId: string) => void;
  onDeleteRepository: () => void;
  runWorkspaces: Map<string, LoopWorkspaceEntry>;
  orchestrationRuns: Map<string, RunView>;
  orchestrationAgents: Map<string, string[]>;
  onOpenOrchestrationConversation?: (threadId: string, conversationId: string) => void;
}): React.JSX.Element {
  const [collapsed, setCollapsed] = useState(true);

  return (
    <div className="mb-2">
      <div className="group/repo flex items-center gap-1.5 rounded-sm pl-1.5 pr-1.5 py-1 text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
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
              className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-background hover:text-destructive"
              aria-label={`Delete ${repository.name}`}
              onClick={onDeleteRepository}
            >
              <Icon icon={ForgetGlyph} size="xsm" color="inherit" />
            </button>
          </Tooltip>
          <Tooltip content="New workspace" hasHoverIndication={false}>
            <button
              type="button"
              className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-background hover:text-foreground"
              aria-label={`New workspace in ${repository.name}`}
              onClick={onCreateThread}
            >
              <Icon icon={NewGlyph} size="xsm" color="inherit" />
            </button>
          </Tooltip>
        </div>
      </div>

      {!collapsed && (
        <SidebarDevWorkspace
          repository={repository}
          threads={threads}
          activeThreadId={activeThreadId}
          onNavigate={onNavigate}
          onCreateThread={onCreateThread}
          runWorkspaces={runWorkspaces}
          orchestrationRuns={orchestrationRuns}
          orchestrationAgents={orchestrationAgents}
          onOpenOrchestrationConversation={onOpenOrchestrationConversation}
        />
      )}
    </div>
  );
}
