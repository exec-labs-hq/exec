import { Button } from '@astryxdesign/core/Button';
import { ArrowUpLeft, Check, CircleAlert, Clock3, MessageSquare, Square } from 'lucide-react';

import { SemanticToken } from '../../../components/SemanticToken.js';
import { workerOutcomeCopy } from '../model/worker-outcome-copy.js';

export interface WorkerOutcomeCardProps {
  readonly displayName: string;
  readonly title: string;
  readonly liveness?: string;
  readonly failureCode?: string | null;
  readonly report?: string | null;
  readonly reportSource?: 'explicit' | 'fallback' | null;
  readonly onClose?: () => void;
  readonly onOpenParent?: () => void;
  readonly canRestart?: boolean;
  readonly onRestart?: () => void;
}

/** Shared task outcome for managed chats and settled delegated terminals. */
export function WorkerOutcomeCard({ displayName, title, liveness, failureCode, report, reportSource,
  onClose, onOpenParent, canRestart = false, onRestart }: WorkerOutcomeCardProps): React.JSX.Element {
  const failed = liveness === 'failed' || Boolean(failureCode);
  const completed = liveness === 'ready';
  const preparing = !failed && ['queued', 'starting', 'working', 'quiet', 'waiting_for_children'].includes(liveness ?? '');
  const Glyph = failed ? CircleAlert : completed ? Check : preparing ? Clock3 : Square;
  const needsInput = liveness === 'needs_parent';
  const label = failed ? (failureCode === 'terminated_by_signal' ? 'Interrupted' : 'Failed')
    : completed ? 'Completed' : needsInput ? 'Needs you' : liveness === 'stopping' ? 'Stopping'
      : preparing ? (liveness === 'queued' ? 'Queued' : 'Preparing') : liveness === 'stopped' ? 'Stopped' : 'Unavailable';
  const copy = workerOutcomeCopy(liveness, failureCode);

  return (
    <div className="exec-scrollable flex h-full min-h-0 overflow-y-auto bg-background px-6 py-10">
      <article aria-label={`${displayName} task status`} className="m-auto w-full max-w-lg py-6">
        <div className="mb-5 flex items-center gap-3">
          <div className={`flex size-9 shrink-0 items-center justify-center rounded-sm ${failed ? 'bg-destructive/10 text-destructive' : completed ? 'bg-success/10 text-success' : 'bg-muted text-muted-foreground'}`}>
            <Glyph aria-hidden="true" className="size-4.5" strokeWidth={1.5} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="type-caption text-muted-foreground">{displayName}</p>
            <h2 className="text-base font-medium tracking-tight text-foreground">{copy.heading}</h2>
          </div>
          <SemanticToken label={label} tone={failed ? 'danger' : completed ? 'success' : needsInput || liveness === 'stopping' ? 'warning' : 'neutral'} className="shrink-0" />
        </div>

        <div className="rounded-card border border-border bg-card p-4">
          <div className="mb-2 flex items-center gap-1.5 type-caption text-muted-foreground">
            <MessageSquare aria-hidden="true" className="size-3" strokeWidth={1.5} />
            <span>Delegated task</span>
          </div>
          <h3 className="break-words text-sm font-medium leading-relaxed text-foreground">{title || displayName}</h3>
          <div role="status" className="mt-4 space-y-1 border-t border-border pt-3 text-xs leading-relaxed text-muted-foreground">
            <p>{copy.description}</p>
            {copy.guidance && <p>{copy.guidance}</p>}
          </div>
        </div>

        {report && (
          <section aria-label="Agent report" className="mt-4 rounded-card border border-border p-4">
            <h3 className="mb-2 type-caption font-medium text-foreground">{reportSource === 'fallback' ? 'Captured final message' : 'Latest report'}</h3>
            <p className="exec-scrollable max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">{report}</p>
          </section>
        )}

        {(onOpenParent || onClose || (canRestart && onRestart)) && (
          <div className="mt-5 flex flex-wrap items-center gap-2">
            {onOpenParent && <Button label="Back to parent chat" icon={<ArrowUpLeft aria-hidden="true" className="size-3.5" />} variant="secondary" size="sm" onClick={onOpenParent} />}
            {canRestart && onRestart && <Button label="Try again" variant="secondary" size="sm" onClick={onRestart} />}
            {onClose && <Button label="Close tab" variant="secondary" size="sm" onClick={onClose} />}
          </div>
        )}
      </article>
    </div>
  );
}
