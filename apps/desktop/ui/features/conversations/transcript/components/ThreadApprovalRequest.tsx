import { useState } from 'react';
import type { ThreadApprovalRequestProps } from '../model/thread-primitives.js';

/** One focused, harness-supplied approval request. */
export function ThreadApprovalRequest({
  title,
  description,
  choices,
  choiceMode = 'single',
  submitLabel = 'Continue',
  onSubmit,
}: ThreadApprovalRequestProps): React.JSX.Element {
  const [selected, setSelected] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const hasChoice = selected.length > 0;

  const toggle = (id: string): void => {
    setSelected((current) => choiceMode === 'single'
      ? [id]
      : current.includes(id) ? current.filter((currentId) => currentId !== id) : [...current, id]);
  };

  const submit = async (): Promise<void> => {
    if (!hasChoice || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(selected);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="w-full min-w-0 max-w-full rounded-card border border-border bg-card p-3 shadow-inset-hairline" aria-label="Decision required">
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className="mt-1 size-1.5 rounded-pill bg-act" />
        <div>
          <h2 className="type-button text-foreground">{title}</h2>
          {description && <p className="mt-1 type-caption text-muted-foreground">{description}</p>}
        </div>
      </div>
      <div className="mt-2 flex flex-col gap-0.5" role={choiceMode === 'single' ? 'radiogroup' : 'group'}>
        {choices.map((choice) => {
          const chosen = selected.includes(choice.id);
          return (
            <button
              key={choice.id}
              type="button"
              role={choiceMode === 'single' ? 'radio' : 'checkbox'}
              aria-checked={chosen}
              onClick={() => toggle(choice.id)}
              className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-left transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span aria-hidden="true" className={`flex size-4 shrink-0 items-center justify-center border border-border-strong ${choiceMode === 'single' ? 'rounded-pill' : 'rounded-sm'} ${chosen ? 'bg-primary text-primary-foreground' : 'text-transparent'}`}>
                <span className={`size-1.5 rounded-pill bg-current transition-transform duration-(--duration-fast) ${chosen ? 'scale-100' : 'scale-0'}`} />
              </span>
              <span className="type-caption text-foreground">{choice.label}</span>
              {choice.description && <span className="type-hint ml-auto normal-case tracking-normal text-muted-foreground">{choice.description}</span>}
            </button>
          );
        })}
      </div>
      <div className="mt-3 flex justify-end">
        <button
          type="button"
          disabled={!hasChoice || submitting}
          onClick={() => void submit()}
          className="rounded-sm bg-primary px-3 py-1.5 type-button text-primary-foreground transition-[background-color,opacity,transform] duration-(--duration-fast) enabled:hover:bg-primary/90 enabled:active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
        >
          {submitting ? 'Sending' : submitLabel}
        </button>
      </div>
    </section>
  );
}
