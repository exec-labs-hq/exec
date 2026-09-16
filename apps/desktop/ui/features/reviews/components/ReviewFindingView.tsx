import type { ReviewFindingContext, ReviewFindingWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { surfaceBottomInset } from '../../workspace/diffs/public.js';
import { ReviewFindingAnnotation } from './ReviewFindingAnnotation.js';

/** Center Workspace view for a finding whose reviewed source is no longer available. */
export function ReviewFindingView({ tab, onFix, bottomInset }: {
  tab: ReviewFindingWorkspaceTab;
  onFix: (finding: ReviewFindingContext) => void;
  bottomInset: number;
}): React.JSX.Element {
  return <div className="flex h-full min-h-0 flex-col bg-background"><div className="grid min-h-0 flex-1 place-items-center px-6" style={{ paddingBottom: surfaceBottomInset(bottomInset) }}><div className="w-full max-w-2xl">
    <ReviewFindingAnnotation finding={tab.finding} onFix={onFix} />
    <p className="mt-3 text-center type-caption leading-[1.5] text-muted-foreground">This file is no longer part of the current changes.</p>
  </div></div></div>;
}
