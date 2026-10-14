import { Icon } from '@astryxdesign/core/Icon';
import { CheckGlyph, PriorityUrgentGlyph, StopGlyph, ToolGlyph } from '../../../components/icons/index.js';

export interface WorkerSettledCardProps {
  readonly displayName: string;
  readonly title: string;
  readonly liveness?: string;
  readonly failureCode?: string | null;
  /** Bounded worker handoff or captured final message, available after PTY output is gone. */
  readonly report?: string | null;
  readonly reportSource?: 'explicit' | 'fallback' | null;
  readonly onClose?: () => void;
  readonly canRestart?: boolean;
  readonly onRestart?: () => void;
}

/**
 * Clean status presentation for a settled worker terminal session.
 * Rendered when a native worker process has finished, stopped, or terminated
 * and has no active PTY output stream.
 */
export function WorkerSettledCard({
  displayName,
  title,
  liveness,
  failureCode,
  report,
  reportSource,
  onClose,
  canRestart = false,
  onRestart,
}: WorkerSettledCardProps): React.JSX.Element {
  const isFailed = liveness === 'failed' || Boolean(failureCode);
  const isCompleted = liveness === 'ready';
  const isStopped = liveness === 'stopped';

  const badgeText = isFailed
    ? (failureCode === 'terminated_by_signal' ? 'Terminated' : 'Failed')
    : isCompleted
      ? 'Completed'
      : isStopped
        ? 'Stopped'
        : 'Closed';

  const badgeClass = isFailed
    ? 'bg-destructive/10 text-destructive border-destructive/20'
    : isCompleted
      ? 'bg-primary/10 text-primary border-primary/20'
      : 'bg-muted text-muted-foreground border-border';

  const sentence = isFailed
    ? (failureCode === 'terminated_by_signal'
        ? 'Worker process was terminated. No active terminal session is running.'
        : `Worker process failed${failureCode ? ` (${failureCode})` : ''}.`)
    : isCompleted
      ? 'Worker finished its delegated task.'
      : isStopped
        ? 'Worker execution was stopped.'
        : 'This terminal session has ended.';

  const glyph = isFailed
    ? PriorityUrgentGlyph
    : isCompleted
      ? CheckGlyph
      : isStopped
        ? StopGlyph
        : ToolGlyph;

  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center bg-background p-6">
      <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-card border border-border bg-panel p-6 text-center shadow-panel">
        <div className="flex size-10 items-center justify-center rounded-full bg-muted text-foreground">
          <Icon icon={glyph} size="md" color="inherit" />
        </div>
        <div className="space-y-1">
          <div className="flex items-center justify-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">{title || displayName}</h3>
            <span className={`inline-flex items-center rounded-sm border px-1.5 py-0.5 text-[10.5px] font-medium ${badgeClass}`}>
              {badgeText}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">{displayName}</p>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {sentence}
        </p>
        {report ? (
          <div className="w-full rounded-sm border border-border bg-muted/40 p-3 text-left">
            <p className="mb-1 text-[10.5px] font-medium text-foreground">
              {reportSource === 'fallback' ? 'Captured final message' : 'Latest report'}
            </p>
            <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
              {report}
            </p>
          </div>
        ) : null}
        <div className="mt-2 flex items-center gap-2">
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              className="rounded-sm bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring"
            >
              Close Tab
            </button>
          ) : null}
          {canRestart && onRestart ? (
            <button
              type="button"
              onClick={onRestart}
              className="rounded-sm border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-secondary-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-2 focus-visible:ring-ring"
            >
              Restart
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
