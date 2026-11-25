import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { WarningGlyph } from '../../../components/icons/index.js';
import { MarkdownPreview } from '../../workspace/public.js';
import type { ReviewReport } from '../../reviews/public.js';
import type { PlanBoardItem, PlanFile } from '../model/plan-board.js';
import { stripPlanHeader } from '../model/plan-document.js';
import { OVERVIEW_TAB, REVIEWS_TAB } from '../model/plan-presentation.js';
import type { PlanFileState } from '../runtime/usePlanFile.js';
import { PLAN_PANEL_ID } from './PlanDrawerNav.js';
import { PlanOverview } from './PlanOverview.js';
import { PlanReviews } from './PlanReviews.js';

/** The scrolling content region of the plan drawer. */
export function PlanDrawerPane({
  repositoryId,
  item,
  active,
  activeFile,
  file,
  nowMs,
  editorBusy,
  onOpenReport,
}: {
  repositoryId: string;
  item: PlanBoardItem;
  active: string;
  activeFile: PlanFile | null;
  file: PlanFileState;
  nowMs: number;
  editorBusy: boolean;
  /** Open a review report in the editor; null without a workspace. */
  onOpenReport: ((report: ReviewReport) => void) | null;
}): React.JSX.Element {
  return (
    <div
      // The drawer opens focused here, on this quiet scroll region instead of the first
      // header button, so no tooltip or focus ring shows until someone uses the keyboard.
      // It also makes arrow keys and Page Up/Down scroll long content.
      data-autofocus="true"
      tabIndex={-1}
      className="kanban-scroller min-h-0 min-w-0 flex-1 overflow-y-auto outline-none [scrollbar-gutter:stable]"
    >
      <div
        id={PLAN_PANEL_ID}
        role="tabpanel"
        aria-labelledby={`plan-tab-${active}`}
        className="w-full px-6 pb-5 pt-4"
      >
        {item.invalidReason !== null && (
          <p data-plan-invalid className="m-0 mb-4 flex items-start gap-2 rounded-sm border border-border px-3 py-2 text-[12px] leading-[17px] text-foreground">
            <span role="img" aria-label="Invalid header" className="flex h-[17px] shrink-0 items-center text-warning">
              <Icon icon={WarningGlyph} size="xsm" color="inherit" />
            </span>
            <span>{`${item.invalidReason}.`}</span>
          </p>
        )}
        {active === OVERVIEW_TAB && <PlanOverview item={item} nowMs={nowMs} />}
        {active === REVIEWS_TAB && (
          <PlanReviews repositoryId={repositoryId} folder={item.folder} nowMs={nowMs} editorBusy={editorBusy} onOpenReport={onOpenReport} />
        )}
        {activeFile !== null && file.status === 'loading' && (
          <p role="status" className="m-0 py-6 text-center text-[12px] text-muted-foreground">Loading</p>
        )}
        {activeFile !== null && file.status === 'error' && (
          <>
            <ErrorNotice
              title="Couldn't open this file."
              action={{ label: 'Try again', onClick: () => file.reload() }}
            />
            <div className="flex justify-center py-6">
              <Button label="Try again" variant="secondary" size="sm" onClick={() => void file.reload()} />
            </div>
          </>
        )}
        {activeFile !== null && file.status === 'ready' && (
          <div>
            <MarkdownPreview content={activeFile.name === 'request.md'
              ? file.content
              : stripPlanHeader(file.content, activeFile.name === 'plan.md')} />
          </div>
        )}
      </div>
    </div>
  );
}
