import { useEffect, useRef, useState } from 'react';
import type { WorkspaceReviewFindingGroup } from '../../../entities/workspace/model/review.js';
import type { WorkspaceReview } from '../model/workspace-review.js';
import { startWorkspaceReview } from './startWorkspaceReview.js';
import { WorkspaceReviewRailContent } from './WorkspaceReviewRailContent.js';
import { WorkspaceReviewSecretPathWarning } from './WorkspaceReviewSecretPathWarning.js';
import { useDisplayClock } from '../runtime/useReviewDisplayClock.js';

export interface WorkspaceReviewRailProps {
  review: WorkspaceReview;
  hasWorktree: boolean;
  changedPaths: readonly string[];
  hasUnsavedBuffers: boolean;
  filterPath: string | null;
  onClearFilter: () => void;
  onOpenFinding: (finding: WorkspaceReviewFindingGroup) => void;
  openingCommentId: string | null;
  findingOpenError: string | null;
  onSendToComposer: (findings: readonly WorkspaceReviewFindingGroup[]) => void;
  onOpenSettings: () => void;
  onExitReview: () => void;
}

/** Saved-worktree review rail. It never reads unsaved editor buffers. */
export function WorkspaceReviewRail(props: WorkspaceReviewRailProps): React.JSX.Element {
  const { review, changedPaths } = props;
  const [showLow, setShowLow] = useState(false);
  useDisplayClock(review.isReviewing);
  useEffect(() => { review.flagSecretShapedPaths(changedPaths); }, [changedPaths, review.flagSecretShapedPaths]);
  const retriedConsent = useRef(false);
  useEffect(() => {
    if (review.refusal !== 'consent' || retriedConsent.current) return;
    retriedConsent.current = true;
    const consentFor = review.choices.find((choice) => choice.harnessId && !review.preferences.hasConsent(choice.harnessId))?.harnessId;
    review.clearRefusal();
    if (!consentFor) return;
    void review.preferences.grantConsent(consentFor).then(() => startWorkspaceReview(review), () => undefined);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [review.refusal]);
  useEffect(() => { if (review.isReviewing) retriedConsent.current = false; }, [review.isReviewing]);
  if (!props.hasWorktree) return <p className="px-3 py-6 text-center type-caption text-muted-foreground">Open a task worktree to review saved changes.</p>;
  if (review.refusal === 'secret_paths') return <div className="px-3 py-3"><WorkspaceReviewSecretPathWarning paths={review.secretShapedPaths} onCancel={() => review.clearRefusal()} onContinue={() => { review.clearRefusal(); startWorkspaceReview(review, { secretsAcknowledged: true }); }} /></div>;
  return <WorkspaceReviewRailContent {...props} showLow={showLow} setShowLow={setShowLow} />;
}
