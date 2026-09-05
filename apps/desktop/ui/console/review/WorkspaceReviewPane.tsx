/**
 * The AI review of a worktree's saved changes.
 *
 * Reached from the Review action in the Changes destination row, and from the
 * completion card in the transcript. The panel is narrow and resizable, so
 * paths are monospace and middle-truncated. A single finding card includes
 * all corroborating reports rather than making a person compare duplicate
 * rows or open an individual-report control.
 *
 * The structure is deliberately flat: one status line, then a list. Selecting
 * a finding opens the reviewed file in the center workspace, where its full
 * agent comment belongs beside the diff rather than inside this narrow column.
 * The only rule on the surface is the one under the status line.
 *
 * Comment titles and bodies are rendered as text nodes only. They are produced
 * by a model reading repository content that may try to instruct it, so no
 * Markdown, HTML, auto-linking, or executable scheme is ever interpreted here.
 */
import { useEffect, useRef, useState } from "react";
import { Icon } from "@astryxdesign/core/Icon";
import { LoadingIndicator } from "../../shared/LoadingIndicator.js";
import { ChevronDownGlyph, ChevronRightGlyph, FileGlyph, InfoGlyph } from "../../shared/icons.js";
import { startWorkspaceReview } from "./start-review.js";
import { ReviewProgress, severitySummary, type ReviewRunView } from "./ReviewProgress.js";
import { ReviewFindingContent } from "./ReviewFindingContent.js";
import { ReviewerPicker } from "./ReviewerPicker.js";
import { reviewReasonCopy } from "./review-copy.js";
import { relativeTime, shortTreeId, useDisplayClock } from "./review-time.js";
import { reviewerCountSentence } from "./reviewer-selection.js";
import type { WorkspaceReview } from "./useWorkspaceReview.js";
import type { WorkspaceReviewFindingGroup } from "./workspace-review-finding-groups.js";

const LOW_COLLAPSE_THRESHOLD = 5;

/** Keeps the informative ends of a long path: `src/…/session.ts`. */
function middleTruncate(path: string, budget = 44): string {
  if (path.length <= budget) return path;
  const head = Math.ceil((budget - 1) / 2);
  return `${path.slice(0, head)}…${path.slice(path.length - (budget - 1 - head))}`;
}

/** `12` or `12–18`, and nothing at all for a finding with no line anchor. */
function lineRange(finding: WorkspaceReviewFindingGroup): string | null {
  if (!finding.startLine) return null;
  return finding.endLine && finding.endLine !== finding.startLine
    ? `${finding.startLine}\u2013${finding.endLine}`
    : `${finding.startLine}`;
}

/**
 * One detailed finding card.
 *
 * It puts every corroborating report in one bounded surface. Its single source
 * action opens the captured source, not one reviewer-specific report.
 */
function FindingCard({
  finding,
  opening,
  disabled,
  onOpenFinding,
  labelFor,
}: {
  finding: WorkspaceReviewFindingGroup;
  opening: boolean;
  disabled: boolean;
  onOpenFinding: (finding: WorkspaceReviewFindingGroup) => void;
  labelFor: (harnessId: string) => string;
}): React.JSX.Element {
  const range = lineRange(finding);
  const location = finding.path
    ? `${middleTruncate(finding.path)}${range ? `:${range}` : ""}`
    : null;

  return (
    <li className="min-w-0">
      <article className="w-full min-w-0 rounded-compact-control border border-border bg-card px-3 py-2.5">
        <ReviewFindingContent group={finding} labelFor={labelFor} />
        <button
          type="button"
          id={`workspace-review-finding:${finding.id}`}
          disabled={disabled}
          aria-busy={opening || undefined}
          aria-label={`Open reviewed source: ${finding.representative.title}`}
          title="Open reviewed source"
          onClick={() => onOpenFinding(finding)}
          className="mt-2 flex w-full min-w-0 items-center gap-1.5 rounded-sm text-left text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          {location && (
            <span title={finding.path ?? undefined} className="min-w-0 flex-1 truncate font-mono type-micro">
              {location}
            </span>
          )}
          <span className="ml-auto shrink-0">
            {opening
              ? <LoadingIndicator size="sm" label="Opening finding" visuallyHidden />
              : <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />}
          </span>
        </button>
      </article>
    </li>
  );
}

/**
 * What a review does, on demand rather than in the way.
 *
 * How many reviewers run, what leaves the machine, and where approvals are
 * managed are all worth being able to read - and worth reading once. As two
 * standing paragraphs they pushed the action they described below the fold, so
 * they live behind one quiet glyph that opens on hover or keyboard focus.
 *
 * The panel itself is the hover target, so moving the pointer from the glyph
 * into the note keeps it open and its link clickable.
 */
function ReviewInfo({
  reviewerCount,
  hasUnsavedBuffers,
  onOpenSettings,
}: {
  reviewerCount: number;
  hasUnsavedBuffers: boolean;
  onOpenSettings: () => void;
}): React.JSX.Element {
  return (
    <div className="group relative inline-flex">
      <button
        type="button"
        aria-label="About AI review"
        className="grid h-5 w-5 place-items-center rounded-compact-control text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
      >
        <Icon icon={InfoGlyph} size="xsm" color="inherit" />
      </button>
      <div
        role="note"
        // Downwards: the glyph sits high in a panel that scrolls, so an upward
        // note would open into the clipped edge above it.
        className="pointer-events-none absolute right-0 top-[calc(100%+6px)] z-40 w-56 rounded-card border border-border-strong bg-card p-2.5 opacity-0 transition-opacity duration-(--duration-fast) group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
      >
        <p className="type-micro leading-[1.5] text-muted-foreground">
          {reviewerCountSentence(reviewerCount)}
        </p>
        <p className="mt-1 type-micro leading-[1.5] text-muted-foreground">
          Saved changes are sent to the reviewers you choose.
          {hasUnsavedBuffers && " Only saved worktree changes are reviewed."}
        </p>
        <button
          type="button"
          onClick={onOpenSettings}
          className="mt-1.5 type-micro font-medium text-foreground underline-offset-2 transition-colors duration-(--duration-fast) hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          Manage provider approvals
        </button>
      </div>
    </div>
  );
}

/** A per-batch confirmation. Never remembered, because the risk is per review. */
function SecretPathWarning({
  paths,
  onCancel,
  onContinue,
}: {
  paths: readonly string[];
  onCancel: () => void;
  onContinue: () => void;
}): React.JSX.Element {
  return (
    <div role="dialog" aria-label="Some tracked files may contain secrets" className="rounded-card border border-warning/40 bg-card p-3">
      <p className="type-caption font-medium text-foreground">Some tracked files may contain secrets</p>
      <ul className="mt-1.5 flex flex-col gap-0.5">
        {paths.map((path) => (
          <li key={path} title={path} className="truncate font-mono type-micro text-muted-foreground">
            {middleTruncate(path)}
          </li>
        ))}
      </ul>
      <p className="mt-1.5 type-micro leading-[1.5] text-muted-foreground">
        These files will be shared with the selected providers if you continue.
      </p>
      <div className="mt-2.5 flex items-center justify-end gap-1.5">
        <button
          type="button"
          onClick={onCancel}
          className="h-7 rounded-compact-control px-2 type-button text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          Cancel
        </button>
        <button
          type="button"
          data-autofocus="true"
          onClick={onContinue}
          className="h-7 rounded-compact-control border border-border px-2 type-button text-foreground transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          Review anyway
        </button>
      </div>
    </div>
  );
}

export function WorkspaceReviewPane({
  review,
  hasWorktree,
  changedPaths,
  hasUnsavedBuffers,
  filterPath,
  onClearFilter,
  onOpenFinding,
  openingCommentId,
  findingOpenError,
  onSendToComposer,
  onOpenSettings,
  onExitReview,
}: {
  review: WorkspaceReview;
  hasWorktree: boolean;
  /** Saved changed paths, for the empty state and the secret-shape check. */
  changedPaths: readonly string[];
  hasUnsavedBuffers: boolean;
  /** Set when a person opened this view from a file row's count. */
  filterPath: string | null;
  onClearFilter: () => void;
  onOpenFinding: (finding: WorkspaceReviewFindingGroup) => void;
  /** One request at a time keeps repeated row presses from racing the center pane. */
  openingCommentId: string | null;
  findingOpenError: string | null;
  /** One finding, or every visible finding, as composer context. */
  onSendToComposer: (findings: readonly WorkspaceReviewFindingGroup[]) => void;
  onOpenSettings: () => void;
  /** Back to the file list, from the breadcrumb that says where you are. */
  onExitReview: () => void;
}): React.JSX.Element {
  const [showLow, setShowLow] = useState(false);
  useDisplayClock(review.isReviewing);
  const now = Date.now();

  const { flagSecretShapedPaths } = review;
  useEffect(() => {
    flagSecretShapedPaths(changedPaths);
  }, [changedPaths, flagSecretShapedPaths]);

  const labelFor = (harnessId: string): string =>
    review.agents.find((agent) => agent.harnessId === harnessId)?.displayName ?? harnessId;

  // The same path the Review control in the toolbar takes, so approval cannot
  // be recorded by one entry point and skipped by the other.
  const beginReview = (options?: { secretsAcknowledged?: boolean }): void => {
    startWorkspaceReview(review, options);
  };

  // A consent refusal from native is the authority, and it is answered the same
  // way: record the approval, then continue. Guarded so one refusal can never
  // become a loop of submissions.
  const retriedConsent = useRef(false);
  useEffect(() => {
    if (review.refusal !== "consent" || retriedConsent.current) return;
    retriedConsent.current = true;
    const consentFor = review.choices.find(
      (choice) => choice.harnessId && !review.preferences.hasConsent(choice.harnessId),
    )?.harnessId;
    review.clearRefusal();
    if (!consentFor) return;
    void review.preferences.grantConsent(consentFor).then(
      () => beginReview(),
      () => undefined,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [review.refusal]);
  useEffect(() => {
    if (review.isReviewing) retriedConsent.current = false;
  }, [review.isReviewing]);

  if (!hasWorktree) {
    return (
      <p className="px-3 py-6 text-center type-caption text-muted-foreground">
        Open a task worktree to review saved changes.
      </p>
    );
  }

  if (review.refusal === "secret_paths") {
    return (
      <div className="px-3 py-3">
        <SecretPathWarning
          paths={review.secretShapedPaths}
          onCancel={() => review.clearRefusal()}
          onContinue={() => {
            review.clearRefusal();
            // Acknowledged for this submission only. The warning is never
            // remembered, because the risk is per set of changed files.
            beginReview({ secretsAcknowledged: true });
          }}
        />
      </div>
    );
  }

  const latest = review.latest;
  // The batch whose findings are on screen, which is not always the newest one:
  // starting a new review must not blank the results of the last.
  const displayed = review.displayed;
  const isStale = !!displayed
    && displayed.state === "completed"
    && displayed.id !== review.current?.id;
  const visibleFindings = filterPath
    ? review.findings.filter((finding) => finding.path === filterPath)
    : review.findings;
  const counts = visibleFindings.reduce<Record<string, number>>((totals, finding) => {
    totals[finding.severity] = (totals[finding.severity] ?? 0) + 1;
    return totals;
  }, {});
  const reportCount = visibleFindings.reduce((total, finding) => total + finding.reports.length, 0);
  const findingsSummary = reportCount > visibleFindings.length
    ? `${visibleFindings.length} ${visibleFindings.length === 1 ? 'finding' : 'findings'} from ${reportCount} reviewer reports`
    : null;
  const lowCount = counts.low ?? 0;
  const collapseLow = lowCount > LOW_COLLAPSE_THRESHOLD && !showLow;
  const shown = collapseLow
    ? visibleFindings.filter((finding) => finding.severity !== "low")
    : visibleFindings;

  const runViews: ReviewRunView[] = (latest?.runs ?? []).map((run) => ({
    id: run.id,
    harnessLabel: labelFor(run.harnessId),
    modelLabel: run.modelId,
    state: run.state,
    reasonCode: run.reasonCode,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    commentCount: review.runCommentCounts[run.id] ?? 0,
  }));
  const failedRuns = runViews.filter((run) => run.state === "failed");
  // Who reads the next review is a standing decision, so it is simply on
  // screen. Reviewing is the one state that hides it: changing a selection
  // mid-review answers a question nobody asked.
  const setupOpen = !review.isReviewing;
  // What the review is about: the batch's own count while one exists, and the
  // live saved count before that.
  const fileCount = latest?.changedFileCount ?? changedPaths.length;

  return (
    <div className="flex min-w-0 flex-col pb-3">
      {/* The top line says what the review is about and nothing else. When it
          ran and who ran it are facts about a finished review, so they sit at
          the end of the findings rather than above them. */}
      {/* One rule, above, where the panel actually begins. Below it the space
         does the separating: a second rule boxed the line in and made a 28px
         band look like a toolbar it is not. */}
      <div className="flex min-w-0 items-center gap-1.5 border-t border-border px-3 py-1">
        {/* The way back is the subject of the review itself.
            The reviewed files are a fact this line has to state anyway, so the
            count is the door: press what you want to see. No breadcrumb path to
            parse, no back arrow that exists only to undo. */}
        <button
          type="button"
          onClick={onExitReview}
          title="Show the changed files"
          className="flex min-w-0 shrink-0 items-center gap-1 rounded-compact-control px-1 py-0.5 type-micro text-foreground transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <Icon icon={FileGlyph} size="xsm" color="inherit" />
          <span>{fileCount}</span>
          <span className="text-muted-foreground">{fileCount === 1 ? "file" : "files"}</span>
        </button>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <ReviewInfo
            reviewerCount={review.choices.length}
            hasUnsavedBuffers={hasUnsavedBuffers}
            onOpenSettings={onOpenSettings}
          />
          {review.isReviewing && (
            <button
              type="button"
              onClick={review.stop}
              className="h-5 rounded-compact-control px-1.5 type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              Stop
            </button>
          )}
        </div>
      </div>

      {setupOpen && (
        <div className="px-3 pt-2.5">
          {changedPaths.length === 0 ? (
            <p className="type-micro leading-[1.5] text-muted-foreground">
              Make and save changes in this worktree, then return here for AI feedback.
            </p>
          ) : (
            <>
              <ReviewerPicker
                choices={review.choices}
                agents={review.agents}
                modelsFor={review.modelsFor}
                isDisabled={review.isSubmitting || review.isPreparing}
                onChange={review.setChoice}
                onAdd={review.addChoice}
                onRemove={review.removeChoice}
              />
              {review.error && (
                <p role="alert" className="mt-1.5 type-micro leading-[1.5] text-danger">
                  {review.error}
                </p>
              )}
            </>
          )}
        </div>
      )}

      {/* Reviewer rows appear while work is in flight. A settled, healthy
          review says what it found, not who was asked. */}
      {review.isReviewing && latest && (
        <div className="px-3 pt-2.5">
          <ReviewProgress runs={runViews} />
        </div>
      )}

      {/* A reviewer that could not finish is the exception that still has to be
          said, in the same closed vocabulary and without a section of its own. */}
      {!review.isReviewing && failedRuns.length > 0 && (
        <ul className="flex flex-col gap-1 px-3 pt-2.5">
          {failedRuns.map((run) => (
            <li key={run.id} className="min-w-0">
              <p className="truncate type-micro text-foreground">
                {run.harnessLabel}
                <span className="text-muted-foreground"> · {run.modelLabel}</span>
              </p>
              <p className="type-micro leading-[1.45] text-warning">
                {reviewReasonCopy(run.reasonCode)}
              </p>
            </li>
          ))}
        </ul>
      )}

      {review.isReviewing && displayed && latest && displayed.id !== latest.id && (
        // The findings below belong to the previous review, not to the one
        // still running. Saying so is what keeps them from being read as
        // early results.
        <p className="px-3 pt-2 type-micro leading-[1.5] text-muted-foreground">
          Showing the previous review while this one runs.
        </p>
      )}

      {isStale && (
        <p className="px-3 pt-2 type-micro leading-[1.5] text-muted-foreground">
          Reviewed an earlier version of these changes. Findings may have moved.
        </p>
      )}

      {findingOpenError && (
        <p role="alert" className="px-3 pt-2 type-micro leading-[1.5] text-danger">
          {findingOpenError}
        </p>
      )}

      {visibleFindings.length > 0 && (
        <section className="pt-2">
          <div className="flex min-w-0 items-center gap-2 px-3 pb-1">
            <p className="min-w-0 flex-1 truncate type-micro text-muted-foreground">
              {[severitySummary(counts), findingsSummary].filter(Boolean).join(" \u00b7 ")}
            </p>
            {/* One press hands every finding on screen to the agent. Filtered
                to what is visible, because a hidden finding is one a person has
                not agreed to send. */}
            <button
              type="button"
              onClick={() => onSendToComposer(shown)}
              className="shrink-0 rounded-compact-control border border-agent/25 bg-agent/10 px-1.5 py-0.5 type-micro font-medium text-agent transition-colors duration-(--duration-fast) hover:border-agent/40 hover:bg-agent/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              Fix all with AI
            </button>
            {filterPath && (
              <button
                type="button"
                onClick={onClearFilter}
                className="shrink-0 type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
              >
                Show all
              </button>
            )}
          </div>
          <ul className="flex flex-col gap-1.5 px-3">
            {shown.map((finding) => (
              <FindingCard
                key={finding.id}
                finding={finding}
                opening={openingCommentId === finding.representative.id}
                disabled={openingCommentId !== null}
                onOpenFinding={onOpenFinding}
                labelFor={labelFor}
              />
            ))}
          </ul>
          {lowCount > LOW_COLLAPSE_THRESHOLD && (
            <button
              type="button"
              aria-expanded={showLow}
              onClick={() => setShowLow((open) => !open)}
              className="mx-1.5 mt-1 flex h-6 items-center gap-1 rounded-sm px-2 type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              <Icon icon={showLow ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
              <span>Low ({lowCount})</span>
            </button>
          )}
        </section>
      )}

      {!review.isReviewing && latest && visibleFindings.length === 0 && (
        <p className="px-3 pt-3 type-micro leading-[1.5] text-muted-foreground">
          No findings in these changes.
        </p>
      )}

      {/* When it ran, who ran it, and exactly what it read. The provenance of
          the findings above, under the findings it describes. */}
      {!review.isReviewing && (
        <p className="mt-3 min-w-0 truncate px-3 type-micro text-muted-foreground/70">
          {latest ? (
            <>
              {[
                relativeTime(latest.completedAt ?? latest.createdAt, now) ?? "Reviewed",
                runViews.map((run) => run.harnessLabel).join(", "),
              ].filter(Boolean).join(" \u00b7 ")}
              {" \u00b7 "}
              <span title={`Tree ${latest.treeOid}`} className="font-mono">
                tree {shortTreeId(latest.treeOid)}
              </span>
            </>
          ) : changedPaths.length === 0 ? (
            "Nothing to review"
          ) : (
            "Not reviewed yet"
          )}
        </p>
      )}
    </div>
  );
}
