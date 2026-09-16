import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph, ChevronRightGlyph, FileGlyph } from '../../../components/icons/index.js';
import type { WorkspaceReviewFindingGroup } from '../../../entities/workspace/model/review.js';
import type { WorkspaceReview } from '../model/workspace-review.js';
import { reviewReasonCopy } from '../model/review-copy.js';
import { relativeTime, shortTreeId } from '../runtime/useReviewDisplayClock.js';
import { ReviewProgress, severitySummary, type ReviewRunView } from '../components/ReviewProgress.js';
import { ReviewerPicker } from '../components/ReviewerPicker.js';
import { LOW_COLLAPSE_THRESHOLD } from './review-rail-model.js';
import { WorkspaceReviewFindingCard } from './WorkspaceReviewFindingCard.js';
import { WorkspaceReviewInfo } from './WorkspaceReviewInfo.js';

export function WorkspaceReviewRailContent({ review, changedPaths, hasUnsavedBuffers, filterPath, onClearFilter, onOpenFinding, openingCommentId, findingOpenError, onSendToComposer, onOpenSettings, onExitReview, showLow, setShowLow }: {
  review: WorkspaceReview;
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
  showLow: boolean;
  setShowLow: React.Dispatch<React.SetStateAction<boolean>>;
}): React.JSX.Element {
  const now = Date.now();
  const labelFor = (harnessId: string): string => review.agents.find((agent) => agent.harnessId === harnessId)?.displayName ?? harnessId;
  const latest = review.latest;
  const displayed = review.displayed;
  const isStale = !!displayed && displayed.state === 'completed' && displayed.id !== review.current?.id;
  const visibleFindings = filterPath ? review.findings.filter((finding) => finding.path === filterPath) : review.findings;
  const counts = visibleFindings.reduce<Record<string, number>>((totals, finding) => ({ ...totals, [finding.severity]: (totals[finding.severity] ?? 0) + 1 }), {});
  const reportCount = visibleFindings.reduce((total, finding) => total + finding.reports.length, 0);
  const findingsSummary = reportCount > visibleFindings.length ? `${visibleFindings.length} ${visibleFindings.length === 1 ? 'finding' : 'findings'} from ${reportCount} reviewer reports` : null;
  const lowCount = counts.low ?? 0;
  const shown = lowCount > LOW_COLLAPSE_THRESHOLD && !showLow ? visibleFindings.filter((finding) => finding.severity !== 'low') : visibleFindings;
  const runViews: ReviewRunView[] = (latest?.runs ?? []).map((run) => ({ id: run.id, harnessLabel: labelFor(run.harnessId), modelLabel: run.modelId, state: run.state, reasonCode: run.reasonCode, startedAt: run.startedAt, completedAt: run.completedAt, commentCount: review.runCommentCounts[run.id] ?? 0 }));
  const failedRuns = runViews.filter((run) => run.state === 'failed');
  const fileCount = latest?.changedFileCount ?? changedPaths.length;
  return <div className="flex min-w-0 flex-col pb-3">
    <div className="flex min-w-0 items-center gap-1.5 border-t border-border px-3 py-1">
      <button type="button" onClick={onExitReview} title="Show the changed files" className="flex min-w-0 shrink-0 items-center gap-1 rounded-compact-control px-1 py-0.5 type-micro text-foreground transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"><Icon icon={FileGlyph} size="xsm" color="inherit" /><span>{fileCount}</span><span className="text-muted-foreground">{fileCount === 1 ? 'file' : 'files'}</span></button>
      <div className="ml-auto flex shrink-0 items-center gap-0.5"><WorkspaceReviewInfo reviewerCount={review.choices.length} hasUnsavedBuffers={hasUnsavedBuffers} onOpenSettings={onOpenSettings} />{review.isReviewing && <button type="button" onClick={review.stop} className="h-5 rounded-compact-control px-1.5 type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">Stop</button>}</div>
    </div>
    {!review.isReviewing && <div className="px-3 pt-2.5">{changedPaths.length === 0 ? <p className="type-micro leading-[1.5] text-muted-foreground">Make and save changes in this worktree, then return here for AI feedback.</p> : <><ReviewerPicker choices={review.choices} agents={review.agents} modelsFor={review.modelsFor} isDisabled={review.isSubmitting || review.isPreparing} onChange={review.setChoice} onAdd={review.addChoice} onRemove={review.removeChoice} />{review.error && <p role="alert" className="mt-1.5 type-micro leading-[1.5] text-danger">{review.error}</p>}</>}</div>}
    {review.isReviewing && latest && <div className="px-3 pt-2.5"><ReviewProgress runs={runViews} /></div>}
    {!review.isReviewing && failedRuns.length > 0 && <ul className="flex flex-col gap-1 px-3 pt-2.5">{failedRuns.map((run) => <li key={run.id} className="min-w-0"><p className="truncate type-micro text-foreground">{run.harnessLabel}<span className="text-muted-foreground"> · {run.modelLabel}</span></p><p className="type-micro leading-[1.45] text-warning">{reviewReasonCopy(run.reasonCode)}</p></li>)}</ul>}
    {review.isReviewing && displayed && latest && displayed.id !== latest.id && <p className="px-3 pt-2 type-micro leading-[1.5] text-muted-foreground">Showing the previous review while this one runs.</p>}
    {isStale && <p className="px-3 pt-2 type-micro leading-[1.5] text-muted-foreground">Reviewed an earlier version of these changes. Findings may have moved.</p>}
    {findingOpenError && <p role="alert" className="px-3 pt-2 type-micro leading-[1.5] text-danger">{findingOpenError}</p>}
    {visibleFindings.length > 0 && <section className="pt-2"><div className="flex min-w-0 items-center gap-2 px-3 pb-1"><p className="min-w-0 flex-1 truncate type-micro text-muted-foreground">{[severitySummary(counts), findingsSummary].filter(Boolean).join(' · ')}</p><button type="button" onClick={() => onSendToComposer(shown)} className="shrink-0 rounded-compact-control border border-agent/25 bg-agent/10 px-1.5 py-0.5 type-micro font-medium text-agent transition-colors duration-(--duration-fast) hover:border-agent/40 hover:bg-agent/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">Fix all with AI</button>{filterPath && <button type="button" onClick={onClearFilter} className="shrink-0 type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">Show all</button>}</div><ul className="flex flex-col gap-1.5 px-3">{shown.map((finding) => <WorkspaceReviewFindingCard key={finding.id} finding={finding} opening={openingCommentId === finding.representative.id} disabled={openingCommentId !== null} onOpenFinding={onOpenFinding} labelFor={labelFor} />)}</ul>{lowCount > LOW_COLLAPSE_THRESHOLD && <button type="button" aria-expanded={showLow} onClick={() => setShowLow((open) => !open)} className="mx-1.5 mt-1 flex h-6 items-center gap-1 rounded-sm px-2 type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"><Icon icon={showLow ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" /><span>Low ({lowCount})</span></button>}</section>}
    {!review.isReviewing && latest && visibleFindings.length === 0 && <p className="px-3 pt-3 type-micro leading-[1.5] text-muted-foreground">No findings in these changes.</p>}
    {!review.isReviewing && <p className="mt-3 min-w-0 truncate px-3 type-micro text-muted-foreground/70">{latest ? <>{[relativeTime(latest.completedAt ?? latest.createdAt, now) ?? 'Reviewed', runViews.map((run) => run.harnessLabel).join(', ')].filter(Boolean).join(' · ')}{' · '}<span title={`Tree ${latest.treeOid}`} className="font-mono">tree {shortTreeId(latest.treeOid)}</span></> : changedPaths.length === 0 ? 'Nothing to review' : 'Not reviewed yet'}</p>}
  </div>;
}
