import { useState } from 'react';
import { ShieldQuestion } from 'lucide-react';
import { showErrorToast } from '../../../../components/toast.js';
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
    } catch {
      showErrorToast('Could not send your response. Try again.', 'transcript:approval');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="w-full min-w-0 max-w-full rounded-card border border-border-strong bg-card" aria-label="Decision required">
      <div className="flex min-w-0 items-center gap-3 px-4 pt-4">
        <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-act/10 text-act">
          <ShieldQuestion className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="type-hint normal-case tracking-normal text-muted-foreground">Approval requested</p>
          <h2 className="type-button text-foreground break-words [overflow-wrap:anywhere]">{title}</h2>
        </div>
      </div>
      {description && (
        <pre className="mx-4 mt-3 max-h-48 overflow-auto rounded-sm border border-border bg-background/60 p-3 type-mono text-muted-foreground whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{description}</pre>
      )}
      <div className="flex flex-col gap-1.5 p-4" role={choiceMode === 'single' ? 'radiogroup' : 'group'} aria-label={title}>
        {choices.map((choice) => {
          const chosen = selected.includes(choice.id);
          return (
            <button
              key={choice.id}
              type="button"
              role={choiceMode === 'single' ? 'radio' : 'checkbox'}
              aria-checked={chosen}
              disabled={submitting}
              onClick={() => toggle(choice.id)}
              className={`flex min-w-0 items-center gap-3 rounded-sm border px-3 py-2.5 text-left transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 ${chosen ? 'border-primary/50 bg-primary/10' : 'border-border'}`}
            >
              <span aria-hidden="true" className={`flex size-4 shrink-0 items-center justify-center border border-border-strong ${choiceMode === 'single' ? 'rounded-pill' : 'rounded-sm'} ${chosen ? 'bg-primary text-primary-foreground' : 'text-transparent'}`}>
                <span className={`size-1.5 rounded-pill bg-current transition-transform duration-(--duration-fast) ${chosen ? 'scale-100' : 'scale-0'}`} />
              </span>
              <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                <span className="block type-caption text-foreground">{choice.label}</span>
                {choice.description && <span className="block type-hint normal-case tracking-normal text-muted-foreground">{choice.description}</span>}
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3">
        <span className="type-hint normal-case tracking-normal text-muted-foreground">{choiceMode === 'single' ? 'Choose one option' : 'Choose applicable options'}</span>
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
