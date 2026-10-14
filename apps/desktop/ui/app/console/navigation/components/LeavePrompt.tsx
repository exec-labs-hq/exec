import type { LeaveBlockReason } from '../model/leave-guard.js';
import { LEAVE_PROMPT_COPY } from '../model/leave-guard.js';

/** The only confirmation UI shown when a guarded navigation is blocked. */
export function LeavePrompt({
  reason,
  onDecide,
}: {
  reason: LeaveBlockReason;
  onDecide: (leave: boolean) => void;
}): React.JSX.Element {
  const copy = LEAVE_PROMPT_COPY[reason];
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      role="dialog"
      aria-modal="true"
      aria-label={copy.title}
    >
      <div className="absolute inset-0 bg-black/40" onClick={() => onDecide(false)} />
      <div className="relative w-[380px] rounded-card border border-border bg-card shadow-floating">
        <div className="px-5 pt-5">
          <p className="text-[13px] font-medium leading-snug text-foreground">{copy.title}</p>
          <p className="pt-1.5 text-[12px] leading-5 text-muted-foreground">{copy.body}</p>
        </div>
        <div className="flex items-center justify-end gap-2 px-5 pb-5 pt-4">
          <button
            type="button"
            autoFocus
            onClick={() => onDecide(false)}
            className="rounded-sm border border-border px-2.5 py-1 text-[12px] text-foreground transition-colors duration-(--duration-fast) interactive-surface"
          >
            {copy.leave ? 'Stay' : 'Got it'}
          </button>
          {copy.leave && (
            <button
              type="button"
              onClick={() => onDecide(true)}
              className="rounded-sm px-2.5 py-1 text-[12px] text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
            >
              {copy.leave}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
