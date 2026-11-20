import { useState } from 'react';
import type { useBotEffortDraft } from '../runtime/useBotEffortDraft.js';
import { BotEffortControl } from './BotEffortControl.js';

/** Compact, dialog-aware effort control using only the bound model's reported options. */
export function BotEffortSettings({ value, disabled }: {
  value: ReturnType<typeof useBotEffortDraft>;
  disabled: boolean;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Model reasoning" className="flex min-w-0 flex-col gap-1.5 rounded-card border border-border bg-card/60 px-3 py-2">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="type-caption font-medium text-foreground">Reasoning effort</p>
          {value.model && <p title={value.model.displayName} className="truncate type-micro text-muted-foreground">{value.model.displayName}</p>}
        </div>
        {value.model && <BotEffortControl modelName={value.model.displayName} efforts={value.efforts}
          effort={value.effort} onEffortChange={value.setEffort} open={open} onOpenChange={setOpen} disabled={disabled || value.loading} />}
      </div>
      {value.error ? <p role="alert" className="type-micro text-destructive">{value.error}{' '}
        <button type="button" disabled={disabled} onClick={value.retry}
          className="rounded-sm px-1 font-medium text-primary outline-none interactive-surface focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">Retry</button>
      </p> : <p role={value.loading ? 'status' : undefined} className="type-micro text-muted-foreground">
        {value.loading ? 'Loading effort options...' : value.efforts.length > 0
          ? 'Saved for this model on this device, across bots and projects.'
          : value.model ? 'This model manages its own reasoning effort.' : 'Effort options are unavailable for this model.'}
      </p>}
    </section>
  );
}
