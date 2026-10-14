import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { LoopGlyph } from '../../../components/icons/index.js';
import { loopWorkspacePresentation, type LoopWorkspaceMetadata } from '../model/sidebar-workspace.js';

export function LoopWorkspaceSidebarMark({thread}: {thread: LoopWorkspaceMetadata}): React.JSX.Element | null {
  const presentation = loopWorkspacePresentation(thread);
  if (!presentation) return null;
  return <Tooltip content={presentation.label} hasHoverIndication={false}>
    <span role="img" aria-label={presentation.label} className="flex shrink-0 items-center text-muted-foreground">
      <Icon icon={LoopGlyph} size="xsm" color="inherit" />
    </span>
  </Tooltip>;
}

export function LoopWorkspacePausedAction({thread, onOpenLoopRun}: {thread: LoopWorkspaceMetadata; onOpenLoopRun?: (loopId: string, runId: string) => void}): React.JSX.Element | null {
  const target = loopWorkspacePresentation(thread)?.pausedRun;
  if (!target || !onOpenLoopRun) return null;
  return <button type="button" aria-label={thread.loopName?.trim() ? `View paused Run for ${thread.loopName.trim()}` : 'View paused Loop Run'}
    className="shrink-0 rounded-sm px-1.5 py-1 text-[11px] text-primary outline-none interactive-surface focus-visible:ring-2 focus-visible:ring-ring"
    onClick={(event) => {event.stopPropagation(); onOpenLoopRun(target.loopId, target.runId);}}>
    View Run
  </button>;
}
