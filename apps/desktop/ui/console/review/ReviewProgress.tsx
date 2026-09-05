/**
 * What the reviewers are doing, and what they concluded.
 *
 * One component for both surfaces, because a reviewer's state machine is the
 * same whether it is reading a plan or a diff. Only the words around it differ.
 *
 * Two rules shape everything here. State is carried by a glyph *and* text, never
 * by colour alone. And the live region announces batch-level transitions only:
 * a person using a screen reader wants to hear "2 of 3 reviewers finished", not
 * a timer ticking or every comment as it lands.
 */
import { Icon } from "@astryxdesign/core/Icon";
import { LoadingIndicator } from "../../shared/LoadingIndicator.js";
import { CheckGlyph, EndGlyph, PriorityUrgentGlyph } from "../../shared/icons.js";
import { reviewReasonCopy } from "./review-copy.js";
import { elapsedSince, useDisplayClock } from "./review-time.js";

/** One reviewer, reduced to what a progress row needs. */
export interface ReviewRunView {
  id: string;
  harnessLabel: string;
  modelLabel: string;
  /** `queued` | `running` | `succeeded` | `failed` | `stopped`. */
  state: string;
  reasonCode?: string | null;
  /** Seconds since the epoch, from durable state rather than a local clock. */
  startedAt?: number | null;
  completedAt?: number | null;
  commentCount?: number;
}

export function isTerminalRun(state: string): boolean {
  return state === "succeeded" || state === "failed" || state === "stopped";
}

function countLabel(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * The right-hand status of a reviewer row.
 *
 * Always short, because it shares one line with the reviewer's name in a 300px
 * rail. A failure says "Unavailable" here and explains itself on its own line
 * below, where a full sentence has the width to be read.
 */
function runStatus(run: ReviewRunView, now: number): string {
  switch (run.state) {
    case "queued":
      return "Waiting";
    case "running": {
      const elapsed = elapsedSince(run.startedAt, now);
      return elapsed ? `Reviewing · ${elapsed}` : "Reviewing";
    }
    case "succeeded":
      return countLabel(run.commentCount ?? 0, "comment");
    case "stopped":
      return "Stopped";
    default:
      return "Unavailable";
  }
}

/**
 * Astryx's `Icon` spreads caller props after its own, so a `className` here
 * replaces the class that carries width and height and the glyph renders at its
 * intrinsic size. Colour goes on a wrapper instead, and `color="inherit"`
 * picks it up.
 */
function RunGlyph({ state }: { state: string }): React.JSX.Element {
  if (state === "running") return <LoadingIndicator size="sm" label="Review in progress" visuallyHidden />;
  if (state === "succeeded") {
    return (
      <span className="grid place-items-center text-success">
        <Icon icon={CheckGlyph} size="xsm" color="inherit" />
      </span>
    );
  }
  if (state === "stopped") {
    return <Icon icon={EndGlyph} size="xsm" color="inherit" />;
  }
  if (state === "queued") {
    // A hollow ring: waiting is a real state, and an empty cell reads as a
    // rendering fault rather than a reviewer that has not started.
    return (
      <span
        aria-hidden="true"
        className="h-2 w-2 rounded-pill border border-border-strong"
      />
    );
  }
  return (
    <span className="grid place-items-center text-warning">
      <Icon icon={PriorityUrgentGlyph} size="xsm" color="inherit" />
    </span>
  );
}

export function ReviewProgress({
  runs,
  headline,
  onStop,
}: {
  runs: readonly ReviewRunView[];
  /** Left of the summary line, e.g. "Revision 12" or "12 files". Optional
   *  where the surface already says what is being reviewed above the rows. */
  headline?: string;
  /** Omitted once nothing is left to stop. */
  onStop?: () => void;
}): React.JSX.Element {
  const finished = runs.filter((run) => isTerminalRun(run.state)).length;
  const running = finished < runs.length;
  // The clock exists for its re-render, not its value: it simply brings this
  // component back every 30 seconds so the durations below are recomputed from
  // durable timestamps. A missed tick therefore delays a label rather than
  // corrupting it, and a settled batch schedules no timer at all.
  useDisplayClock(running);
  const now = Date.now();

  const summary = running
    ? `${finished} of ${runs.length} reviewers finished`
    : `${countLabel(runs.length, "reviewer")} finished`;

  return (
    <div className="min-w-0">
      {headline && <p className="truncate type-micro text-muted-foreground">{headline}</p>}
      {/* Slightly more air between reviewers than inside one, so a wrapped
          explanation stays visibly attached to the row it belongs to. */}
      <div className={(headline ? "mt-1.5 " : "") + "flex flex-col gap-1.5"}>
        {runs.map((run) => (
          <div key={run.id} className="min-w-0">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="grid h-3.5 w-3.5 shrink-0 place-items-center">
                <RunGlyph state={run.state} />
              </span>
              <span className="min-w-0 flex-1 truncate type-micro text-foreground">
                {run.harnessLabel}
                <span className="text-muted-foreground"> · {run.modelLabel}</span>
              </span>
              <span
                className={
                  "shrink-0 pl-1.5 type-micro "
                  + (run.state === "failed" ? "text-warning" : "text-muted-foreground")
                }
              >
                {runStatus(run, now)}
              </span>
            </div>
            {/* A full sentence gets its own line, aligned to the text column so
                it reads as this reviewer's explanation rather than a new row.
                Squeezed onto the line above, it crowded out the model name. */}
            {run.state === "failed" && (
              <p className="mt-0.5 pl-5 type-micro leading-[1.45] text-warning">
                {reviewReasonCopy(run.reasonCode)}
              </p>
            )}
          </div>
        ))}
      </div>
      <div className="mt-2 flex items-center gap-1.5">
        {/* Batch transitions only. A timer tick or an arriving comment must not
            interrupt what a person is reading. */}
        <p aria-live="polite" className="min-w-0 flex-1 truncate type-micro text-muted-foreground">
          {summary}
        </p>
        {running && onStop && (
          <button
            type="button"
            onClick={onStop}
            className="h-6 shrink-0 rounded-compact-control px-1.5 type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            Stop
          </button>
        )}
      </div>
    </div>
  );
}

/** Severity ordering shared by both surfaces: high, then medium, then low. */
export const SEVERITY_ORDER: Readonly<Record<string, number>> = { high: 0, med: 1, low: 2 };

/** How a stored severity is written for a person. */
export function severityLabel(severity: string): string {
  if (severity === "high") return "High";
  if (severity === "med") return "Medium";
  return "Low";
}

/** The one place severity becomes a colour, so the two surfaces cannot drift. */
export function severityTone(severity: string): string {
  if (severity === "high") return "text-danger";
  if (severity === "med") return "text-warning";
  return "text-muted-foreground";
}

/** "2 high · 5 medium · 8 low", omitting whichever buckets are empty. */
export function severitySummary(counts: Record<string, number>): string {
  return ["high", "med", "low"]
    .filter((severity) => (counts[severity] ?? 0) > 0)
    .map((severity) => `${counts[severity]} ${severityLabel(severity).toLowerCase()}`)
    .join(" · ");
}
