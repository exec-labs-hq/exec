import { ReviewFindingAnnotation } from './ReviewFindingDetail.js';
import type { ReviewFindingContext, ReviewFindingWorkspaceTab } from '../workspace-tabs.js';
import { surfaceBottomInset } from '../editor/composer-clearance.js';

/**
 * A center workspace view for a finding that has no retrievable file diff.
 *
 * Keeping this distinct from a file tab prevents a null path from entering any
 * file read or save workflow while retaining the minimal finding and its one
 * action, which attaches the finding and asks the chosen agent to fix it.
 */
export function ReviewFindingView({
  tab,
  onFix,
  bottomInset,
}: {
  tab: ReviewFindingWorkspaceTab;
  onFix: (finding: ReviewFindingContext) => void;
  bottomInset: number;
}): React.JSX.Element {
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div
        className="grid min-h-0 flex-1 place-items-center px-6"
        style={{ paddingBottom: surfaceBottomInset(bottomInset) }}
      >
        <div className="w-full max-w-2xl">
          <ReviewFindingAnnotation finding={tab.finding} onFix={onFix} />
          <p className="mt-3 text-center type-caption leading-[1.5] text-muted-foreground">
            This file is no longer part of the current changes.
          </p>
        </div>
      </div>
    </div>
  );
}
