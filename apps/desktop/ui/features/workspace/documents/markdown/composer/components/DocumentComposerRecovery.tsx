import type { DocumentAgentRecovery } from '../../../agent/model/contracts.js';

/** The one recovery action group for a document-agent turn held after failure. */
export function DocumentComposerRecovery({ recovery }: {
  recovery: DocumentAgentRecovery;
}): React.JSX.Element {
  return (
    <div
      role="alert"
      className="mx-auto mb-1.5 flex max-w-[680px] flex-wrap items-center gap-x-3 gap-y-1.5 rounded-sm border border-border bg-muted/40 px-2.5 py-2"
    >
      <p className="min-w-0 flex-1 type-caption text-foreground">{recovery.message}</p>
      <div className="flex shrink-0 items-center gap-1.5">
        <button type="button" onClick={recovery.onRetry} className="rounded-sm border border-border px-2 py-0.5 type-micro text-foreground transition-colors duration-(--duration-fast) interactive-surface">
          {recovery.retryLabel}
        </button>
        {recovery.onKeepAgentText && <button type="button" onClick={recovery.onKeepAgentText} className="rounded-sm px-2 py-0.5 type-micro text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground">
          Keep the agent&apos;s version
        </button>}
      </div>
    </div>
  );
}
