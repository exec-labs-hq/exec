import { useState } from 'react';

/** A comment body that remains complete in the DOM while its initial rail view is bounded. */
export function PlanCommentBody({ body }: { body: string }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const text = body.trim();
  const isLong = text.length > 280 || text.split('\n').length > 6;

  return (
    <>
      <p
        className={
          'mt-1 whitespace-pre-wrap type-caption leading-[1.5] text-foreground '
          + (isLong && !expanded ? 'line-clamp-6' : '')
        }
      >
        {text}
      </p>
      {isLong && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          className="mt-0.5 rounded-sm type-micro font-medium text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  );
}
