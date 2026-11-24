import { Icon } from '@astryxdesign/core/Icon';
import { useId, useState } from 'react';

import { ChevronDownGlyph } from '../../../components/icons/index.js';
import { formatTimeAgo } from '../../../components/time-ago.js';
import { SettingsGroup, SettingsRow, SettingsStatus } from '../../settings/public.js';
import type { PlanBoardItem } from '../model/plan-board.js';
import { planFileTitle, planNextStep, planProgress, planState } from '../model/plan-presentation.js';

/**
 * This plan at a glance, as one compact Settings group: its state and what
 * happens next, its summary, checklist progress, the latest review, and when
 * it last changed. It reads the live board, so it updates with every poll.
 * The checklist row lists every item inside the same group, expanded on
 * open, and collapses only when the toggle is pressed.
 */
export function PlanOverview({
  item,
  nowMs,
}: {
  item: PlanBoardItem;
  nowMs: number;
}): React.JSX.Element {
  const state = planState(item);
  const fileCount = item.files.filter((file) => file.checklist !== null).length;
  const checklistFiles = item.files.filter((file) => file.checklist !== null);
  const review = item.latestReview;
  const checklistId = useId();
  // Expanded on open so every item is visible without a toggle.
  const [checklistExpanded, setChecklistExpanded] = useState(true);
  const muted = (text: string): React.JSX.Element => (
    <span className="type-hint normal-case tracking-normal text-muted-foreground">{text}</span>
  );

  return (
    <div className="[&>section]:mt-0">
      <SettingsGroup>
        <SettingsRow
          title="Status"
          description={planNextStep(item)}
          control={<SettingsStatus label={state.label} tone={state.tone} />}
        />
        {item.summary !== '' && <SettingsRow title="Summary" description={item.summary} />}
        {item.checklistTotal > 0 && (
          <SettingsRow
            title="Checklist"
            description={`${item.checklistDone} of ${item.checklistTotal} items done across ${fileCount} ${fileCount === 1 ? 'file' : 'files'}`}
            control={(
              <>
                <ProgressBar done={item.checklistDone} total={item.checklistTotal} />
                <button
                  type="button"
                  data-plan-overview-checklist-toggle
                  aria-expanded={checklistExpanded}
                  aria-controls={checklistId}
                  aria-label={`${checklistExpanded ? 'Hide' : 'Show'} checklist, ${item.checklistDone} of ${item.checklistTotal} done`}
                  onClick={() => setChecklistExpanded((value) => !value)}
                  className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-compact-control text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
                >
                  <span
                    aria-hidden="true"
                    className={`flex shrink-0 transition-transform duration-(--duration-fast) ${checklistExpanded ? 'rotate-180' : ''}`}
                  >
                    <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
                  </span>
                </button>
              </>
            )}
          >
            {checklistExpanded && (
              <div id={checklistId} data-plan-overview-checklist>
                {checklistFiles.map((file) => {
                  const list = file.checklist!;
                  return (
                    <section key={file.name} aria-label={`${planFileTitle(file)} checklist`}>
                      <p className="m-0 flex items-baseline gap-1.5 pt-1 text-[12px] leading-4">
                        <span className="font-medium text-foreground">{file.label}</span>
                        {file.topic !== null && <span className="min-w-0 truncate text-muted-foreground">{file.topic}</span>}
                        <span className="ml-auto shrink-0 pl-2 text-[11.5px] tabular-nums text-muted-foreground">{`${list.done}/${list.total}`}</span>
                      </p>
                      <ul className="m-0 list-none pb-1 pl-0">
                        {list.items.map((entry) => (
                          <li key={entry.id} data-plan-overview-checklist-item className="flex items-start gap-2 py-1 text-[12px] leading-4">
                            {/* The same read-only check the rendered plan file uses. */}
                            <span aria-hidden="true" className="exec-doc-check shrink-0" data-checked={entry.done} />
                            <span className={entry.done ? 'min-w-0 text-muted-foreground' : 'min-w-0 text-foreground'}>
                              <span className="sr-only">{entry.done ? 'Done: ' : 'Not done: '}</span>
                              {entry.text}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  );
                })}
              </div>
            )}
          </SettingsRow>
        )}
        {review !== null && (
          <SettingsRow
            title="Latest review"
            description={`${review.openCount} open of ${review.totalCount} ${review.totalCount === 1 ? 'finding' : 'findings'}`}
            control={muted(formatTimeAgo(review.reviewedAt, nowMs) || 'Unknown')}
          />
        )}
        <SettingsRow title="Last updated" control={muted(formatTimeAgo(item.updatedAt, nowMs) || 'Unknown')} />
      </SettingsGroup>
    </div>
  );
}

function ProgressBar({ done, total }: { done: number; total: number }): React.JSX.Element {
  return (
    // Centred on the row title's line, where Settings aligns every control.
    <span aria-hidden="true" className="flex h-5 items-center">
      <span className="block h-[3px] w-24 overflow-hidden rounded-pill bg-muted">
        <span
          className="block h-full rounded-pill bg-primary transition-[width] duration-(--duration-medium)"
          style={{ width: `${planProgress(done, total)}%` }}
        />
      </span>
    </span>
  );
}
