import { SemanticToken } from '../../../components/SemanticToken.js';
import { HarnessIcon } from '../../agents/HarnessIcon.js';
import type { PopoverSessionItem } from './model/worktree-activity.js';

/** One session as the popover and the full list both draw it: harness icon, truncated chat, timestamp, status. */
export function SidebarSessionSummary({ session }: { session: PopoverSessionItem }): React.JSX.Element {
  return (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <div className="flex size-3.5 shrink-0 items-center justify-center">
          <HarnessIcon harnessId={session.harnessId} label={session.harnessId} size="sm" />
        </div>
        <div className="min-w-0 flex-1">
          <span className="block truncate type-caption font-medium text-foreground">{session.title}</span>
          <span className="block truncate type-hint normal-case tracking-normal tabular-nums text-muted-foreground">
            {session.timestamp}
          </span>
        </div>
      </div>
      <SemanticToken tone={session.tone} label={session.statusLabel} className="shrink-0 font-medium" />
    </>
  );
}
