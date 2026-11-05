import { SemanticToken } from '../../../components/SemanticToken.js';

/** A titled group in the task sidebar card. A count shows as a token on the right, a summary as quiet text. */
export function OverviewSection({ title, count, aside, children }: {
  title: string;
  count?: number;
  aside?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section aria-label={title} className="flex flex-col pb-1.5 [&+&]:border-t [&+&]:border-border">
      <h3 className="flex items-baseline justify-between gap-2 px-4 pb-1 pt-2.5 type-caption text-muted-foreground">
        <span>{title}</span>
        {aside && <span className="min-w-0 truncate">{aside}</span>}
        {count !== undefined && <SemanticToken label={String(count)} />}
      </h3>
      {children}
    </section>
  );
}

/** One quiet, full-width row. Callers add their own left inset through `style`. */
export const OVERVIEW_ROW = 'mx-1.5 flex min-w-0 items-center gap-2 rounded-sm px-2.5 py-1.5 text-left type-caption interactive-surface focus-visible:ring-2 focus-visible:ring-ring';
