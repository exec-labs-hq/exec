import type { JSX } from 'react';

interface ThreadDecisionReceiptProps {
  kind: 'approval' | 'question';
  /** The approval title or the question prompt. */
  prompt: string;
  /** The described command or change, for approvals. */
  summary?: string;
  /** The resolved answer. Empty while a fresh answer is still being persisted. */
  answer: string;
}

/**
 * A settled decision, shown as quiet history rather than an action.
 *
 * An answered approval or question must never disappear from the transcript, so
 * this renders the durable record of what was asked and answered. It is
 * deliberately flatter and calmer than the interactive card: no shadow, muted
 * surface, and no controls.
 */
export function ThreadDecisionReceipt({
  kind,
  prompt,
  summary,
  answer,
}: ThreadDecisionReceiptProps): JSX.Element {
  const heading = kind === 'question' ? 'Question answered' : 'Decision recorded';
  return (
    <section
      className="w-full min-w-0 max-w-full rounded-card border border-border/60 bg-card/40 px-3 py-2"
      aria-label="Answered decision"
    >
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className="mt-1 size-1.5 rounded-pill bg-muted-foreground/50" />
        <div className="min-w-0">
          <h2 className="type-hint normal-case tracking-normal text-muted-foreground">{heading}</h2>
          <p className="mt-0.5 type-caption text-foreground break-words [overflow-wrap:anywhere] [word-break:break-word]">
            {prompt}
          </p>
          {summary && (
            <p className="mt-0.5 type-caption text-muted-foreground break-words [overflow-wrap:anywhere] [word-break:break-word]">
              {summary}
            </p>
          )}
          {answer.trim() !== '' && (
            <p className="mt-1 type-caption text-foreground break-words [overflow-wrap:anywhere] [word-break:break-word]">
              <span className="text-muted-foreground">Answer: </span>
              {answer}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
