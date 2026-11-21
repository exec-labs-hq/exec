import { SettingsGroup, SettingsRow, SettingsStatus } from '../../settings/public.js';
import type { PlanBoardItem } from '../model/plan-board.js';
import { formatTimeAgo } from '../../../components/time-ago.js';
import { planNextStep, planProgress, planState } from '../model/plan-presentation.js';

/**
 * This plan at a glance, as one compact Settings group: its state and what
 * happens next, its summary, checklist progress, the latest review, and when
 * it last changed. It reads the
 * live board, so it updates with every poll.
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
  const review = item.latestReview;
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
            control={<ProgressBar done={item.checklistDone} total={item.checklistTotal} />}
          />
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
