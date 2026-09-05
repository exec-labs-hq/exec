/**
 * The plan's one review home.
 *
 * Three states in a fixed order, never two at once: set reviewers up, watch
 * them work, read what they said. The rail is 300px, so everything here is a
 * row rather than a card and severity is a text label with a coloured bar
 * rather than a badge.
 *
 * There is deliberately no list of past review runs. A finished review leaves
 * its findings behind as comments on the plan, so the only thing a list of
 * earlier runs could add is a timestamp and two counts that nothing can be
 * done with.
 */
import { useMemo, useState } from "react";
import { Icon } from "@astryxdesign/core/Icon";
import { ChevronDownGlyph, ChevronRightGlyph } from "../../../shared/icons.js";
import type { PlanComment, PlanDetail, PlanReviewRun } from "../../../shared/plan-types.js";
import {
  ReviewProgress,
  SEVERITY_ORDER,
  severityLabel,
  severitySummary,
  severityTone,
  type ReviewRunView,
} from "../../review/ReviewProgress.js";
import { ReviewBody, parseReviewBody } from "../../review/ReviewBody.js";
import { ReviewerPicker } from "../../review/ReviewerPicker.js";
import { relativeTime, useDisplayClock } from "../../review/review-time.js";
import { reviewerCountSentence } from "../../review/reviewer-selection.js";
import { LoadingIndicator } from "../../../shared/LoadingIndicator.js";
import type { PlanReview } from "./usePlanReview.js";

/** Low-severity findings collapse past this count, so triage stays scannable. */
const LOW_COLLAPSE_THRESHOLD = 5;

interface Batch {
  id: string;
  createdAt: number;
  completedAt: number | null;
  state: string;
  runs: PlanReviewRun[];
}

/**
 * Group runs into their submissions, newest first.
 *
 * Derived here rather than stored anywhere: a batch's state is whatever its
 * runs say, and a second copy could disagree with the rows beneath it.
 */
function groupBatches(detail: PlanDetail): Batch[] {
  const byBatch = new Map<string, PlanReviewRun[]>();
  for (const run of detail.reviewRuns) {
    const existing = byBatch.get(run.batchId);
    if (existing) existing.push(run);
    else byBatch.set(run.batchId, [run]);
  }
  return [...byBatch.entries()]
    .map(([id, runs]) => {
      const ordered = [...runs].sort((left, right) => left.reviewerOrder - right.reviewerOrder);
      const summary = detail.reviewBatches.find((batch) => batch.id === id);
      const terminal = ordered.every((run) => run.state !== "queued" && run.state !== "running");
      const completedAt = terminal
        ? ordered.reduce<number>((latest, run) => Math.max(latest, epoch(run.completedAt)), 0)
        : 0;
      return {
        id,
        createdAt: summary ? epoch(summary.createdAt) : epoch(ordered[0]?.createdAt),
        completedAt: completedAt || null,
        state: terminal ? "completed" : "running",
        runs: ordered,
      };
    })
    .sort((left, right) => right.createdAt - left.createdAt);
}

/** Service timestamps are ISO strings; the display clock works in seconds. */
function epoch(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : Math.floor(parsed / 1000);
}

function toRunViews(
  runs: readonly PlanReviewRun[],
  comments: readonly PlanComment[],
  labelFor: (harnessId: string) => string,
): ReviewRunView[] {
  return runs.map((run) => ({
    id: run.id,
    harnessLabel: labelFor(run.harnessId),
    modelLabel: run.modelId,
    state: run.state,
    reasonCode: run.reasonCode,
    startedAt: epoch(run.createdAt),
    completedAt: epoch(run.completedAt),
    commentCount: comments.filter((comment) => comment.aiRunId === run.id).length,
  }));
}

/**
 * One finding, closed by default.
 *
 * Closed it is a severity bar, the first line of the finding, and where it
 * lands in the plan. Open it adds the full text and the one action. A rail this
 * narrow cannot show four findings in full and still be read.
 */
function FindingRow({
  comment,
  canDraft,
  onDraftFix,
}: {
  comment: PlanComment;
  canDraft: boolean;
  onDraftFix: () => void;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const severity = comment.severity ?? "low";
  const parts = parseReviewBody(comment.body);
  const headline = parts[0]?.text || comment.body.trim();

  return (
    <article className="min-w-0">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        className="flex w-full min-w-0 items-start gap-1.5 rounded-sm px-1 py-1 text-left transition-colors duration-(--duration-fast) hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
      >
        {/* A severity bar rather than a badge: in a narrow rail a badge steals
            the width the finding itself needs. */}
        <span
          aria-hidden="true"
          className={`mt-[3px] h-3 w-0.5 shrink-0 rounded-pill bg-current ${severityTone(severity)}`}
        />
        <span className="min-w-0 flex-1">
          {/* Closed, a finding is its first sentence. The reasoning and the fix
              are what opening it adds. */}
          <span className="block truncate type-caption leading-[1.45] text-foreground">
            {headline}
          </span>
          <span className="mt-0.5 block truncate type-micro text-muted-foreground">
            {severityLabel(severity)} · {comment.anchorSection || "Plan"}
          </span>
        </span>
        <span className="mt-[1px] shrink-0 text-muted-foreground">
          <Icon icon={expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </button>
      {expanded && (
        <div className="pb-1.5 pl-[14px] pr-1">
          <ReviewBody body={comment.body} />
        </div>
      )}
      {expanded && (
        <div className="flex justify-end pb-1.5 pr-1">
          <button
            type="button"
            disabled={!canDraft}
            onClick={onDraftFix}
            className="type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            Draft fix
          </button>
        </div>
      )}
    </article>
  );
}

export function PlanReviewGroup({
  detail,
  review,
  hasBinding,
  canDraft,
  onDraftFix,
  onDraftPlanUpdates,
}: {
  detail: PlanDetail;
  review: PlanReview;
  hasBinding: boolean;
  /** Whether a mediated proposal can be prepared right now. */
  canDraft: boolean;
  onDraftFix: (commentId: string) => void;
  onDraftPlanUpdates: () => void;
}): React.JSX.Element {
  const [showLow, setShowLow] = useState(false);
  const revision = detail.plan.confirmedPlanRevisionId;
  const batches = useMemo(() => groupBatches(detail), [detail]);
  const labelFor = (harnessId: string): string =>
    review.agents.find((agent) => agent.harnessId === harnessId)?.displayName ?? harnessId;

  const current = batches.find((batch) => batch.state === "running")
    ?? batches.find((batch) => batch.runs.some((run) => run.planRevisionId === revision));
  const currentComments = detail.comments.filter(
    (comment) => comment.source === "ai"
      && comment.planRevisionId === revision
      && current?.runs.some((run) => run.id === comment.aiRunId),
  );
  useDisplayClock(!!current && current.state === "running");
  const now = Date.now();

  const unresolved = currentComments.filter((comment) => comment.state !== "resolved");
  const counts = unresolved.reduce<Record<string, number>>((totals, comment) => {
    const severity = comment.severity ?? "low";
    totals[severity] = (totals[severity] ?? 0) + 1;
    return totals;
  }, {});
  const sorted = [...unresolved].sort((left, right) =>
    (SEVERITY_ORDER[left.severity ?? "low"] ?? 2) - (SEVERITY_ORDER[right.severity ?? "low"] ?? 2));
  const lowCount = counts.low ?? 0;
  const collapseLow = lowCount > LOW_COLLAPSE_THRESHOLD && !showLow;
  const visible = collapseLow
    ? sorted.filter((comment) => (comment.severity ?? "low") !== "low")
    : sorted;

  const unavailable = current?.runs.filter((run) => run.state === "failed").length ?? 0;

  return (
    <div className="min-w-0">
      {/* Setup. Folded away while reviewers are working, because changing a
          selection mid-review answers a question nobody asked. It collapses
          rather than vanishing, so pressing Review reads as one panel changing
          state instead of two panels swapping places. */}
      <div
        aria-hidden={review.isReviewing}
        inert={review.isReviewing}
        className={
          "grid transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-emphasized "
          + (review.isReviewing ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100")
        }
      >
        <div className="min-h-0 overflow-hidden">
          <ReviewerPicker
            choices={review.choices}
            agents={review.agents}
            modelsFor={review.modelsFor}
            isDisabled={review.isSubmitting || review.isPreparing}
            onChange={review.setChoice}
            onAdd={review.addChoice}
            onRemove={review.removeChoice}
          />
          <p className="mt-2 type-micro leading-[1.5] text-muted-foreground">
            {!hasBinding
              ? "Choose Plan with AI to prepare this plan for review."
              : !revision
                ? "Confirm this plan before requesting an AI review."
                : reviewerCountSentence(review.choices.length)}
          </p>
          {review.error && (
            <p role="alert" className="mt-1 type-micro leading-[1.5] text-danger">
              {review.error}
            </p>
          )}
          {/* Disabled until native answers the admission. The batch does not
              exist yet during that window, so a second press would admit a
              second one and charge every provider twice. */}
          <button
            type="button"
            disabled={
              !review.isValid || !hasBinding || !revision
              || review.isSubmitting || review.isPreparing
            }
            onClick={review.submit}
            className="mt-2 h-7 w-full rounded-compact-control bg-primary type-button text-primary-foreground transition-[opacity,transform] duration-(--duration-fast) enabled:hover:opacity-90 enabled:active:scale-[0.99] disabled:bg-muted disabled:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            {review.isPreparing ? (
              <LoadingIndicator label="Preparing review" shade="inherit" />
            ) : "Review plan"}
          </button>
        </div>
      </div>

      {current && (
        <div className={review.isReviewing ? "mode-in" : "mt-3 border-t border-border pt-3"}>
          <ReviewProgress
            runs={toRunViews(current.runs, detail.comments, labelFor)}
            headline={
              current.state === "running"
                // A revision id is opaque, and a fragment of one is noise. What
                // a person needs to know is which artifact is being read.
                ? "Reviewing the confirmed plan"
                : [
                  relativeTime(current.completedAt, now) ?? "Reviewed",
                  severitySummary(counts) || "No comments",
                  unavailable > 0
                    ? `${unavailable} ${unavailable === 1 ? "reviewer" : "reviewers"} unavailable`
                    : null,
                ].filter(Boolean).join(" · ")
            }
            onStop={review.isReviewing ? review.stop : undefined}
          />
        </div>
      )}

      {visible.length > 0 && (
        <div className="mt-3 flex flex-col border-t border-border pt-2">
          {visible.map((comment) => (
            <FindingRow
              key={comment.id}
              comment={comment}
              canDraft={canDraft}
              onDraftFix={() => onDraftFix(comment.id)}
            />
          ))}
          {lowCount > LOW_COLLAPSE_THRESHOLD && (
            <button
              type="button"
              aria-expanded={showLow}
              onClick={() => setShowLow((open) => !open)}
              className="mt-1 flex h-6 items-center gap-1 type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              <Icon icon={showLow ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
              <span>Low ({lowCount})</span>
            </button>
          )}
        </div>
      )}

      {/* Its own separated row, so a mediated proposal cannot be mistaken for
          navigation between past reviews. */}
      {unresolved.length > 0 && (
        <div className="mt-3 border-t border-border pt-3">
          <button
            type="button"
            disabled={!canDraft}
            onClick={onDraftPlanUpdates}
            className="h-7 w-full rounded-compact-control border border-border type-button text-foreground transition-colors duration-(--duration-fast) enabled:hover:bg-muted disabled:text-muted-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            Draft plan updates
          </button>
        </div>
      )}

    </div>
  );
}
