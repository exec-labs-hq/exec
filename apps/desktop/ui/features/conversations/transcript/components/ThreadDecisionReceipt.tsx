import type { JSX } from 'react';
import { ChevronRight, MessageSquareText, Shield } from 'lucide-react';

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
 * compact by default, with the complete request and answer available on demand.
 */
export function ThreadDecisionReceipt({
  kind,
  prompt,
  summary,
  answer,
}: ThreadDecisionReceiptProps): JSX.Element {
  const heading = kind === 'question' ? 'Question answered' : 'Decision recorded';
  const StatusIcon = kind === 'question' ? MessageSquareText : Shield;
  return (
    <section
      className="w-full min-w-0 max-w-full rounded-card border border-border bg-card/40"
      aria-label="Answered decision"
    >
      <details className="group/decision min-w-0">
        <summary className="flex min-w-0 cursor-pointer list-none items-center gap-3 rounded-card px-3 py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <StatusIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block type-hint normal-case tracking-normal text-muted-foreground">{heading}</span>
            <span className="block truncate type-caption text-foreground" title={prompt}>{prompt}</span>
          </span>
          <span className="max-w-[40%] shrink-0 truncate rounded-sm bg-muted px-2 py-1 type-hint normal-case tracking-normal text-foreground" title={answer}>
            {answer.trim() || 'Answered'}
          </span>
          <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) group-open/decision:rotate-90" />
        </summary>
        <div className="min-w-0 space-y-3 border-t border-border px-3 py-3">
          <p className="type-caption text-foreground whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{prompt}</p>
          {summary && (
            <pre className="max-h-48 overflow-auto rounded-sm border border-border bg-background/60 p-3 type-mono text-muted-foreground whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
              {summary}
            </pre>
          )}
          {answer.trim() !== '' && (
            <p className="type-caption text-foreground whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
              <span className="text-muted-foreground">Answer: </span>
              {answer}
            </p>
          )}
        </div>
      </details>
    </section>
  );
}
