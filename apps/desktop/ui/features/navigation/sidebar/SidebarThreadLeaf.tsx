import { Icon } from '@astryxdesign/core/Icon';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { HarnessIcon } from '../../agents/public.js';
import { ArchiveGlyph, ThreadsGlyph } from '../../../components/icons/index.js';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { loopWorkspaceTitle, type LoopWorkspaceEntry } from '../../loops/model/loop-types.js';
import { runStatusMeta } from '../../loops/public.js';
import type { Thread } from '../../../entities/workspace/model/workspace.js';

/** One workspace leaf, with either Loop state or the worktree's harnesses. */
export function SidebarThreadLeaf({
  thread,
  active,
  onOpen,
  onRemove,
  run,
  harnessIds = [],
}: {
  thread: Thread;
  active: boolean;
  onOpen: () => void;
  onRemove: () => void;
  run?: LoopWorkspaceEntry;
  harnessIds?: string[];
}): React.JSX.Element {
  const agents = run ? [] : harnessIds.slice(0, 3);
  return (
    <div className={'group/thread flex items-center rounded-sm ' + (active ? 'bg-accent' : 'hover:bg-muted')}>
      <button
        onClick={onOpen}
        className={'flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1 pl-6 text-left text-[12.5px] ' +
          (active ? 'text-foreground' : 'text-muted-foreground group-hover/thread:text-foreground')}
      >
        <Icon icon={ThreadsGlyph} size="xsm" color="inherit" />
        <span className="truncate">{run ? loopWorkspaceTitle(run) : thread.title}</span>
        {run ? (
          <span className="ml-auto shrink-0" title={runStatusMeta(run.status).label}>
            <StatusDot
              variant={runStatusMeta(run.status).variant}
              label={`${loopWorkspaceTitle(run)}: ${runStatusMeta(run.status).label}`}
            />
          </span>
        ) : (
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {agents.map((harnessId) => (
              <HarnessIcon key={harnessId} harnessId={harnessId} label="" size="sm" />
            ))}
            {thread.queued ? (
              <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-foreground">Queued</span>
            ) : thread.activity ? (
              <span className="h-2 w-2 rounded-full bg-primary" aria-label="Background reply ready" />
            ) : null}
          </span>
        )}
      </button>
      <Tooltip content="Archive" hasHoverIndication={false}>
        <button
          type="button"
          aria-label={`Archive ${thread.title}`}
          onClick={onRemove}
          className="mr-1 hidden h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground group-hover/thread:flex focus-visible:flex"
        >
          <Icon icon={ArchiveGlyph} size="xsm" color="inherit" />
        </button>
      </Tooltip>
    </div>
  );
}
