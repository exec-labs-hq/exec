import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useId, useState } from 'react';

import { formatHarnessName, HarnessIcon } from '../../agents/public.js';
import { ChevronDownGlyph, TaskListGlyph, WarningGlyph } from '../../../components/icons/index.js';
import type { PlanBoardItem } from '../model/plan-board.js';
import { planAttention, planDefaultTab, planKindBadge, planProgress, planReviewAttention } from '../model/plan-presentation.js';
import { PlanCardChecklist } from './PlanCardChecklist.js';

/** Where the modal opens: the project overview, or one file of the plan. */
export interface PlanOpenTarget {
  folder: string;
  tab: string;
}

/**
 * One plan folder. The card says only what the column cannot: the id, the
 * kind when it is not a feature, and whether a person is needed. Progress is
 * one quiet bar that also opens the checklist.
 */
export function PlanBoardCard({
  item,
  laneTitle,
  onOpen,
}: {
  item: PlanBoardItem;
  laneTitle: string;
  onOpen: (target: PlanOpenTarget) => void;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const attention = planAttention(item);
  const review = planReviewAttention(item);
  const openTab = planDefaultTab(item);
  const kind = planKindBadge(item);
  const hasChecklist = item.checklistTotal > 0;
  const progress = `${item.checklistDone} of ${item.checklistTotal}`;
  const progressHint = `Checklist: ${progress} steps done. Click to ${expanded ? 'hide' : 'show'} the steps.`;

  return (
    <article
      data-plan-card={item.folder}
      aria-label={[`${item.id} ${item.title}`, laneTitle, review].filter(Boolean).join(', ')}
      className="interactive-card overflow-hidden rounded-card border border-border/70 bg-card transition-colors duration-(--duration-fast)"
    >
      <button
        type="button"
        data-plan-open
        aria-label={`Open ${item.id} ${item.title}`}
        onClick={() => onOpen({ folder: item.folder, tab: openTab })}
        className="flex w-full cursor-pointer flex-col gap-1 px-3.5 pb-3 pt-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <span className="flex w-full items-center gap-1.5 text-[11.5px] leading-4 text-muted-foreground">
          {item.authorHarnessId !== null && (
            <Tooltip content={`Written by ${formatHarnessName(item.authorHarnessId)}`} hasHoverIndication={false}>
              <span data-plan-author className="flex shrink-0">
                <HarnessIcon
                  harnessId={item.authorHarnessId}
                  label={`Written by ${formatHarnessName(item.authorHarnessId)}`}
                  size="md"
                />
              </span>
            </Tooltip>
          )}
          <span className="tabular-nums">{item.id}</span>
          {kind !== null && <><span aria-hidden="true">·</span><span data-plan-kind>{kind}</span></>}
          {(attention !== null || review !== null) && (
            <span className="ml-auto flex min-w-0 items-center gap-1.5 font-medium text-warning">
              {review !== null && <span data-plan-review className="shrink-0">{review}</span>}
              {review !== null && attention !== null && <span aria-hidden="true">·</span>}
              {item.invalidReason !== null
                ? (
                  // A broken header is rare and its reason is long: the card
                  // shows a quiet mark, and hovering it says what to fix.
                  <Tooltip content={`Invalid header: ${item.invalidReason}.`} hasHoverIndication={false}>
                    <span data-plan-attention role="img" aria-label={attention ?? undefined} className="flex shrink-0">
                      <Icon icon={WarningGlyph} size="xsm" color="inherit" />
                    </span>
                  </Tooltip>
                )
                : attention !== null && <span data-plan-attention className="truncate">{attention}</span>}
            </span>
          )}
        </span>
        <span className="line-clamp-2 text-[13px] font-medium leading-[18px] text-foreground">{item.title}</span>
        {item.summary !== '' && (
          <span data-plan-summary className="line-clamp-2 text-[12px] leading-[17px] text-muted-foreground">
            {item.summary}
          </span>
        )}
      </button>

      {hasChecklist && (
        <Tooltip content={progressHint} hasHoverIndication={false}>
          <button
            type="button"
            data-plan-toggle
            aria-expanded={expanded}
            aria-controls={panelId}
            aria-label={`${expanded ? 'Hide' : 'Show'} checklist, ${progress} done`}
            onClick={() => setExpanded((value) => !value)}
            className="group/toggle flex w-full cursor-pointer items-center gap-2.5 px-3.5 pb-3 text-[11.5px] leading-4 text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
          >
            <span aria-hidden="true" data-plan-progress-icon className="flex shrink-0 group-hover/toggle:text-foreground">
              <Icon icon={TaskListGlyph} size="xsm" color="inherit" />
            </span>
            <span aria-hidden="true" className="h-[3px] min-w-0 flex-1 overflow-hidden rounded-pill bg-muted">
              <span
                className="block h-full rounded-pill bg-primary transition-[width] duration-(--duration-medium)"
                style={{ width: `${planProgress(item.checklistDone, item.checklistTotal)}%` }}
              />
            </span>
            <span data-plan-count className="shrink-0 tabular-nums">{progress}</span>
            <span
              aria-hidden="true"
              className={`flex shrink-0 transition-transform duration-(--duration-fast) group-hover/toggle:text-foreground ${expanded ? 'rotate-180' : ''}`}
            >
              <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
            </span>
          </button>
        </Tooltip>
      )}

      {expanded && hasChecklist && (
        <PlanCardChecklist id={panelId} item={item} onOpenFile={(file) => onOpen({ folder: item.folder, tab: file })} />
      )}
    </article>
  );
}
