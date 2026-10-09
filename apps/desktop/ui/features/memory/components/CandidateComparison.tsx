import { MemoryMarkdown } from './MemoryMarkdown.js';
import { MemoryTitle } from './MemoryTitle.js';
import type { MemoryRecord } from '../model/types.js';

export function CandidateComparison({ target, proposedBody }: {
  target: MemoryRecord | null;
  proposedBody: string;
}): React.JSX.Element | null {
  if (!target) return null;

  return (
    <section aria-labelledby="candidate-comparison-heading" className="rounded-card border border-border bg-card/70 p-4 shadow-panel">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="candidate-comparison-heading" className="type-caption font-semibold text-foreground">Compare with existing memory</h2>
        <MemoryTitle className="type-hint normal-case tracking-normal text-muted-foreground">{target.title}</MemoryTitle>
      </div>
      <div className="grid gap-2.5 sm:grid-cols-2">
        <article className="rounded-sm border border-border bg-muted/30 p-3">
          <h3 className="type-hint normal-case tracking-normal text-muted-foreground">Current memory</h3>
          <MemoryMarkdown className="mt-2">{target.body}</MemoryMarkdown>
        </article>
        <article className="rounded-sm border border-primary/20 bg-primary/5 p-3">
          <h3 className="type-hint normal-case tracking-normal text-primary">Suggested lesson</h3>
          <MemoryMarkdown className="mt-2">{proposedBody}</MemoryMarkdown>
        </article>
      </div>
    </section>
  );
}
