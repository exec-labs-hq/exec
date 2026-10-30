import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';

import { orchestrationChildrenPage } from '../api/messages.js';
import { digestLabel, type ChildrenPage, type DigestRow, type PageCursor, type RosterRow } from '../model/digest.js';
import { BudgetNotice } from './BudgetNotice.js';

export interface DigestSectionProps {
  runId: string;
  /** Changes whenever the run does, so the counts are read again. */
  version: unknown;
  /** Re-reads the run after a person raised its budget. */
  onBudgetRaised: () => void;
}

/**
 * The lead's children when there are too many to list: one row per state, each
 * opened a page at a time. Also where a run that hit its limit asks for more.
 */
export function DigestSection({ runId, version, onBudgetRaised }: DigestSectionProps): React.JSX.Element | null {
  const [page, setPage] = useState<ChildrenPage | null>(null);

  useEffect(() => {
    let cancelled = false;
    orchestrationChildrenPage({ runId }).then(
      (next) => {
        if (!cancelled) setPage(next);
      },
      () => {
        // The tree above stays usable without its digest.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [runId, version]);

  if (!page) return null;
  return (
    <>
      {page.digest.length > 0 && (
        <ul aria-label="Agents by state" className="border-t border-border py-1">
          {page.digest.map((row) => (
            <DigestItem key={row.state} runId={runId} row={row} />
          ))}
        </ul>
      )}
      {page.budgetLeft <= 0 && <BudgetNotice runId={runId} onRaised={onBudgetRaised} />}
    </>
  );
}

function DigestItem({ runId, row }: { runId: string; row: DigestRow }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<RosterRow[]>([]);
  const [cursor, setCursor] = useState<PageCursor | null>(null);
  const [loading, setLoading] = useState(false);

  const load = (after: PageCursor | null): void => {
    setLoading(true);
    orchestrationChildrenPage({ runId, state: row.state, ...(after ? { page: after } : {}) })
      .then((next) => {
        setRows((held) => (after ? [...held, ...next.children] : next.children));
        setCursor(next.page);
      })
      .catch(() => undefined)
      .finally(() => setLoading(false));
  };

  return (
    <li>
      <div className="flex h-7 items-center gap-2 px-3">
        <span className="min-w-0 flex-1 truncate type-caption text-foreground">{digestLabel(row)}</span>
        <Button
          label={open ? 'Collapse' : 'Expand'}
          variant="ghost"
          size="sm"
          aria-expanded={open}
          onClick={() => {
            if (!open && rows.length === 0) load(null);
            setOpen(!open);
          }}
        />
      </div>
      {open && (
        <ul className="pb-1">
          {rows.map((child) => (
            <li key={child.workerId} className="flex h-6 items-center gap-1.5 pl-6 pr-3">
              <span className="min-w-0 flex-1 truncate type-caption text-foreground">{child.title}</span>
            </li>
          ))}
          {cursor && (
            <li className="pl-6 pr-3">
              <Button label="Show more" variant="ghost" size="sm" isDisabled={loading} onClick={() => load(cursor)} />
            </li>
          )}
        </ul>
      )}
    </li>
  );
}
