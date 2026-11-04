import { useState } from 'react';
import type { PersonalWork } from '../model/personal-types.js';
import { COLLAPSE_AFTER, isPinnedRow, personalWorkSummary } from '../model/personal-work-summary.js';
import { PersonalWorkRowView, type PersonalRowActions } from './PersonalWorkRowView.js';

/** One chip group per delegate result. More than four rows collapse behind a summary. */
export function PersonalWorkGroup({ group, actions }: { group: PersonalWork; actions: PersonalRowActions }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const collapsible = group.rows.length > COLLAPSE_AFTER;
  const focused = group.rows.some((row) => row.workerId === actions.focusWorkerId);
  // A requested row opens the group for good, so consuming the request cannot collapse it again.
  if (collapsible && focused && !expanded) setExpanded(true);
  const open = expanded || (collapsible && focused);
  const rows = collapsible && !open ? group.rows.filter(isPinnedRow) : group.rows;
  const hidden = group.rows.length - rows.length;
  return (
    <section aria-label="Work" data-work-group={group.id} className="rounded-card border border-border bg-card px-3 py-2">
      {collapsible && (
        <button type="button" aria-expanded={open} className="flex w-full items-center justify-between gap-2 rounded-sm py-1 text-left type-caption interactive-surface focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setExpanded((open) => !open)}>
          <span>{personalWorkSummary(group.rows)}</span>
          <span className="text-muted-foreground">{open ? 'Hide' : `Show ${hidden} more`}</span>
        </button>
      )}
      {rows.map((row) => <PersonalWorkRowView key={row.workerId} row={row} actions={actions} />)}
    </section>
  );
}
