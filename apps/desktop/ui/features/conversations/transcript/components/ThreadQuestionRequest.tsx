import { useState } from 'react';
import type { ThreadQuestionRequestProps } from '../model/thread-primitives.js';

/** One native free-form question with optional native suggestions. */
export function ThreadQuestionRequest({
  prompt,
  choices = [],
  onSubmit,
}: ThreadQuestionRequestProps): React.JSX.Element {
  const [selected, setSelected] = useState<string | null>(null);
  const [answer, setAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const value = answer.trim() || selected;

  const submit = async (): Promise<void> => {
    if (!value || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(value);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="w-full min-w-0 max-w-full rounded-card border border-border bg-card p-3 shadow-inset-hairline" aria-label="Question from coding agent">
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className="mt-1 size-1.5 rounded-pill bg-act" />
        <div>
          <h2 className="type-button text-foreground">Question</h2>
          <p className="mt-1 type-caption text-muted-foreground">{prompt}</p>
        </div>
      </div>
      {choices.length > 0 && (
        <div className="mt-2 flex flex-col gap-0.5" role="radiogroup" aria-label="Suggested answers">
          {choices.map((choice) => {
            const chosen = selected === choice;
            return (
              <button
                key={choice}
                type="button"
                role="radio"
                aria-checked={chosen}
                onClick={() => { setSelected(choice); setAnswer(''); }}
                className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-left transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span aria-hidden="true" className={`flex size-4 shrink-0 items-center justify-center rounded-pill border border-border-strong ${chosen ? 'bg-primary text-primary-foreground' : 'text-transparent'}`}>
                  <span className={`size-1.5 rounded-pill bg-current transition-transform duration-(--duration-fast) ${chosen ? 'scale-100' : 'scale-0'}`} />
                </span>
                <span className="type-caption text-foreground">{choice}</span>
              </button>
            );
          })}
        </div>
      )}
      <label className="mt-2 block">
        <span className="sr-only">Your answer</span>
        <textarea
          rows={2}
          value={answer}
          onChange={(event) => { setAnswer(event.target.value); if (event.target.value) setSelected(null); }}
          placeholder={choices.length > 0 ? 'Or write an answer' : 'Write an answer'}
          className="block w-full resize-y rounded-sm border border-border bg-background px-2 py-1.5 type-caption text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>
      <div className="mt-3 flex justify-end">
        <button
          type="button"
          disabled={!value || submitting}
          onClick={() => void submit()}
          className="rounded-sm bg-primary px-3 py-1.5 type-button text-primary-foreground transition-[background-color,opacity,transform] duration-(--duration-fast) enabled:hover:bg-primary/90 enabled:active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
        >
          {submitting ? 'Sending' : 'Send answer'}
        </button>
      </div>
    </section>
  );
}
