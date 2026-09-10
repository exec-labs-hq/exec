/**
 * One Loop: what it is for, what it is doing, and what it has done.
 *
 * Two tabs, both stable destinations so a refresh returns to the same place.
 * There is no dashboard band here, and no success rate, average duration, or
 * quality score. Those numbers would be invented: nothing has been executed or
 * evaluated yet, and a metric that reads well while meaning nothing is worse
 * than no metric.
 *
 * The header carries exactly one loud action. Run now is the only thing on this
 * page with a consequence a person wants; Pause and Delete sit behind one quiet
 * control because a destructive action should never be as easy to hit as the
 * useful one beside it.
 */
import { useMemo, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import type { LoopRun, LoopView } from "../../shared/loop-types.js";
import { loopDisplayState, runNeedsAttention } from "../../shared/loop-types.js";
import { Icon } from "@astryxdesign/core/Icon";
import {
  Dot,
  Fact,
  LoopsHeader,
  LoopsScreen,
  NARROW_COLUMN,
  OverflowMenu,
  StatePill,
} from "./loop-surfaces.js";
import {
  formatDuration,
  formatElapsed,
  formatMoment,
  loopStateMeta,
  reasonText,
  runRecovery,
  runStatusMeta,
  triggerMeta,
  triggerSummary,
  triggerLabel,
} from "./loop-ui.js";
import { useLoopRuns } from "./useLoops.js";

export type LoopDetailTab = "overview" | "runs";

export function LoopDetailPage({
  loop,
  tab,
  busy,
  onSelectTab,
  onRunNow,
  onEdit,
  onTogglePause,
  onDelete,
  onOpenRun,
  onOpenReport,
  onStopRun,
  onRetryRun,
  onRetrySync,
  onAcknowledgeRun,
  onBack,
}: {
  loop: LoopView;
  tab: LoopDetailTab;
  busy: boolean;
  onSelectTab: (tab: LoopDetailTab) => void;
  onRunNow: () => void;
  onEdit: () => void;
  onTogglePause: () => void;
  onDelete: () => void;
  onOpenRun: (run: LoopRun) => void;
  onOpenReport: (run: LoopRun) => void;
  onStopRun: (run: LoopRun) => void;
  onRetryRun: (run: LoopRun) => void;
  onRetrySync: () => void;
  onAcknowledgeRun: (run: LoopRun) => void;
  onBack: () => void;
}): React.JSX.Element {
  const { runs, status, hasMore, loadingMore, loadMore } = useLoopRuns(loop.id);
  const state = loopStateMeta(loopDisplayState(loop));
  const trigger = triggerMeta(loop.type);

  return (
    <LoopsScreen>
      <div className={NARROW_COLUMN}>
        <LoopsHeader
          eyebrow={
            <>
              <button
                type="button"
                className="rounded-sm outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground"
                onClick={onBack}
              >
                Loops
              </button>
              <span aria-hidden="true" className="text-muted-foreground/50">
                /
              </span>
              <span className="truncate">{loop.projectName}</span>
            </>
          }
          title={
            <span className="flex min-w-0 items-center gap-2.5">
              <span className="truncate">{loop.name}</span>
              <StatePill variant={state.variant} label={state.label} />
            </span>
          }
          subtitle={
            /* Trigger first, then cadence, then the limit: the same three
               facts, in the same order, as the row this Loop came from. */
            <span className="flex min-w-0 items-center">
              <span className="flex shrink-0 items-center gap-1.5 text-foreground">
                <Icon icon={trigger.glyph} size="xsm" color="inherit" />
                {trigger.label}
              </span>
              <Dot />
              <span className="truncate">{triggerSummary(loop)}</span>
              <Dot />
              <span className="shrink-0">
                Up to {formatDuration(loop.maxRunSeconds)} per Run
              </span>
            </span>
          }
        />

        <div className="mb-4 flex items-center gap-2">
          <Button
            label="Run now"
            variant="primary"
            size="sm"
            isDisabled={busy || loop.state === "paused"}
            onClick={onRunNow}
          />
          <Button label="Edit" variant="secondary" size="sm" onClick={onEdit} />
          <OverflowMenu
            label={`More actions for ${loop.name}`}
            items={[
              {
                id: "pause",
                label: loop.state === "paused" ? "Resume Loop" : "Pause Loop",
                onSelect: onTogglePause,
              },
              {
                id: "delete",
                label: "Delete Loop",
                destructive: true,
                onSelect: onDelete,
              },
            ]}
          />
        </div>

        <nav
          className="mb-3 flex items-center gap-4 border-b border-border"
          role="tablist"
          aria-label="Loop views"
        >
          <TabButton
            label="Overview"
            selected={tab === "overview"}
            onSelect={() => onSelectTab("overview")}
          />
          <TabButton
            label="Runs"
            count={runs.length}
            selected={tab === "runs"}
            onSelect={() => onSelectTab("runs")}
          />
        </nav>

        {status === "error" ? (
          /* A history that could not be read is not an empty history. Saying
             "No Runs yet" when the answer never arrived is the one message
             that makes a person stop trusting the screen. */
          <div className="rounded-card border border-border bg-card/40 px-4 py-10 text-center">
            <p className="text-[12.5px] text-foreground">Could not load this Loop&apos;s Runs.</p>
            <p className="mt-1 text-[11.5px] text-muted-foreground">
              Everything this Loop has done is still recorded on this computer.
            </p>
          </div>
        ) : status === "loading" ? (
          <div className="rounded-card border border-border bg-card/40 px-4 py-10 text-center">
            <p className="text-[11.5px] text-muted-foreground">Loading Runs…</p>
          </div>
        ) : tab === "overview" ? (
          <Overview
            loop={loop}
            runs={runs}
            busy={busy}
            onRunNow={onRunNow}
            onOpenRun={onOpenRun}
            onOpenReport={onOpenReport}
            onStopRun={onStopRun}
            onRetryRun={onRetryRun}
            onRetrySync={onRetrySync}
            onAcknowledgeRun={onAcknowledgeRun}
            onViewAll={() => onSelectTab("runs")}
          />
        ) : (
          <RunsTab
            loop={loop}
            runs={runs}
            hasMore={hasMore}
            loadingMore={loadingMore}
            onLoadMore={loadMore}
            onOpenRun={onOpenRun}
            onOpenReport={onOpenReport}
            onStopRun={onStopRun}
            onRetryRun={onRetryRun}
          />
        )}
      </div>
    </LoopsScreen>
  );
}

function TabButton({
  label,
  count,
  selected,
  onSelect,
}: {
  label: string;
  count?: number;
  selected: boolean;
  onSelect: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      className={`-mb-px flex items-center gap-1.5 border-b py-1.5 text-[12px] outline-none transition-colors duration-(--duration-fast) ${
        selected
          ? "border-foreground text-foreground"
          : "border-transparent text-muted-foreground hover:text-foreground focus-visible:text-foreground"
      }`}
      onClick={onSelect}
    >
      {label}
      {count !== undefined && (
        <span className="text-muted-foreground/70">{count}</span>
      )}
    </button>
  );
}

const SECTION_LABEL =
  "text-[10px] uppercase tracking-[0.06em] text-muted-foreground";

function Overview({
  loop,
  runs,
  busy,
  onRunNow,
  onOpenRun,
  onOpenReport,
  onStopRun,
  onRetryRun,
  onRetrySync,
  onAcknowledgeRun,
  onViewAll,
}: {
  loop: LoopView;
  runs: LoopRun[];
  busy: boolean;
  onRunNow: () => void;
  onOpenRun: (run: LoopRun) => void;
  onOpenReport: (run: LoopRun) => void;
  onStopRun: (run: LoopRun) => void;
  onRetryRun: (run: LoopRun) => void;
  onRetrySync: () => void;
  onAcknowledgeRun: (run: LoopRun) => void;
  onViewAll: () => void;
}): React.JSX.Element {
  /* Runs arrive newest first. "Current" is what this Loop is doing now, and a
     Run that ended badly is never that, however loudly it wants attention:
     showing last week's failure where the Run admitted this morning belongs
     tells a person the opposite of what is true. Problems get their own
     section, directly beneath. */
  const current = runs.find((run) => !isTerminal(run) && !runNeedsAttention(run)) ?? null;
  const problems = runs.filter((run) => runNeedsAttention(run)).slice(0, 3);
  const recent = runs
    .filter((run) => run !== current && !problems.includes(run))
    .slice(0, 3);

  return (
    <div className="space-y-3">
      <section className="rounded-card border border-border bg-card/40 px-3.5 py-3">
        <p className={SECTION_LABEL}>Objective</p>
        <p className="mt-1.5 whitespace-pre-wrap text-[12.5px] leading-relaxed text-foreground">
          {loop.objective}
        </p>
        {/* A flat definition strip, not statistic cards: these are facts about
            the Loop, not measurements of it. */}
        <div className="mt-3 grid grid-cols-2 gap-3 border-t border-border pt-3 sm:grid-cols-4">
          <Fact label="Project">{loop.projectName}</Fact>
          {/* The name only. The line under the title already carries the
              cadence in full, and repeating it here only truncated it. */}
          <Fact label="Trigger">{triggerMeta(loop.type).label}</Fact>
          <Fact label="Next Run">
            {loop.state === "paused" ? "Paused" : formatMoment(loop.nextDueAtMs)}
          </Fact>
          <Fact label="Time limit">{formatDuration(loop.maxRunSeconds)}</Fact>
        </div>
      </section>

      {loop.syncState === "needs-attention" && (
        <section className="rounded-card border border-border bg-card/40 px-3.5 py-3">
          <p className="text-[12.5px] text-foreground">Could not save Loop</p>
          <p className="mt-1 text-[11.5px] text-muted-foreground">
            This Loop runs normally on this computer. Your team cannot see it yet.
          </p>
          <div className="mt-2.5">
            <Button label="Try again" variant="secondary" size="sm" onClick={onRetrySync} />
          </div>
        </section>
      )}

      <section className="rounded-card border border-border bg-card/40 px-3.5 py-3">
        <p className={SECTION_LABEL}>Current Run</p>
        {current ? (
          <CurrentRun
            run={current}
            loop={loop}
            onOpenRun={onOpenRun}
            onOpenReport={onOpenReport}
            onStopRun={onStopRun}
          />
        ) : (
          <div className="mt-2 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-[12.5px] text-foreground">No Runs yet.</p>
              <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                {loop.state === "paused"
                  ? "This Loop is paused."
                  : loop.nextDueAtMs
                    ? `The first Run is scheduled for ${formatMoment(loop.nextDueAtMs)}.`
                    : "Run it now whenever you are ready."}
              </p>
            </div>
            <Button label="Run now" variant="primary" size="sm" isDisabled={busy} onClick={onRunNow} />
          </div>
        )}
        {/* The most common question about any scheduler, answered on the screen
            instead of in a log. */}
        {loop.latestDecision?.decision === "skipped" && (
          <p className="mt-3 text-[11.5px] text-muted-foreground">
            {formatMoment(loop.latestDecision.occurrenceMs ?? loop.latestDecision.decidedAtMs)}{" "}
            skipped: {reasonText(loop.latestDecision.reasonCode)?.toLowerCase()}.
          </p>
        )}
      </section>

      {problems.length > 0 && (
        <section className="rounded-card border border-border bg-card/40">
          <p className={`px-3.5 pt-3 ${SECTION_LABEL}`}>Recent problems</p>
          <div className="divide-y divide-border">
            {problems.map((run) => (
              <div key={run.id} className="px-3.5 py-3">
                <Attention
                  run={run}
                  busy={busy}
                  onOpenRun={onOpenRun}
                  onRetryRun={onRetryRun}
                  onRunNow={onRunNow}
                  onAcknowledgeRun={onAcknowledgeRun}
                />
              </div>
            ))}
          </div>
        </section>
      )}

      {recent.length > 0 && (
        <section className="rounded-card border border-border bg-card/40">
          <div className="flex items-center justify-between px-3.5 py-2.5">
            <p className={SECTION_LABEL}>Recent Runs</p>
            <button
              type="button"
              className="rounded-sm text-[11.5px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground"
              onClick={onViewAll}
            >
              View all
            </button>
          </div>
          <ul className="border-t border-border">
            {recent.map((run) => (
              <RunRow
                key={run.id}
                run={run}
                onOpenRun={onOpenRun}
                onOpenReport={onOpenReport}
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * The one thing a person most needs to know about a ready Run: it is holding
 * this Loop's place, and how to give that place back.
 *
 * Without this line, somebody watching a Loop that has "finished" and is not
 * starting the next occurrence has no way to discover why, and no reason to
 * think Stop is the answer.
 */
function CurrentRun({
  run,
  loop,
  onOpenRun,
  onOpenReport,
  onStopRun,
}: {
  run: LoopRun;
  loop: LoopView;
  onOpenRun: (run: LoopRun) => void;
  onOpenReport: (run: LoopRun) => void;
  onStopRun: (run: LoopRun) => void;
}): React.JSX.Element {
  const meta = runStatusMeta(run.status);
  const waiting = run.status === "queued" ? reasonText(run.reasonCode) : null;
  return (
    <div className="mt-2">
      <StatePill variant={meta.variant} label={meta.label} />
      <p className="mt-1.5 text-[11.5px] text-muted-foreground">
        {formatMoment(run.startedAtMs ?? run.createdAtMs)} · {triggerLabel(run.triggerKind)}
        {waiting ? ` · ${waiting}` : ""}
      </p>
      {run.status === "ready" && (
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          This Run holds this Loop&apos;s place until you stop it or it reaches its{" "}
          {formatDuration(loop.maxRunSeconds)} limit.
        </p>
      )}
      <div className="mt-2.5 flex items-center gap-2">
        {run.status === "ready" && (
          <>
            <Button
              label="Open workspace"
              variant="secondary"
              size="sm"
              onClick={() => onOpenRun(run)}
            />
            <Button
              label="Open report"
              variant="secondary"
              size="sm"
              onClick={() => onOpenReport(run)}
            />
          </>
        )}
        {run.status !== "preparing" && (
          <Button
            label="Cancel run"
            variant="secondary"
            size="sm"
            onClick={() => onStopRun(run)}
          />
        )}
      </div>
      {run.status === "preparing" && (
        <p className="mt-2 text-[11.5px] text-muted-foreground">
          Workspace preparation must finish before this Run can be canceled.
        </p>
      )}
    </div>
  );
}

/** Attention replaces the current-state section rather than stacking a banner
 *  above the page, so there is one place to look and one thing to do. */
function Attention({
  run,
  busy,
  onOpenRun,
  onRetryRun,
  onRunNow,
  onAcknowledgeRun,
}: {
  run: LoopRun;
  busy: boolean;
  onOpenRun: (run: LoopRun) => void;
  onRetryRun: (run: LoopRun) => void;
  onRunNow: () => void;
  onAcknowledgeRun: (run: LoopRun) => void;
}): React.JSX.Element {
  const recovery = runRecovery(run);
  const meta = runStatusMeta(run.status);
  return (
    <div>
      <StatePill variant={meta.variant} label={recovery?.headline ?? meta.label} />
      <p className="mt-1.5 text-[11.5px] text-muted-foreground">
        {formatMoment(run.terminalAtMs ?? run.startedAtMs ?? run.createdAtMs)}
        {recovery?.detail ? ` · ${recovery.detail}` : ""}
      </p>
      <div className="mt-2.5 flex items-center gap-2">
        <Button
          label="Open workspace"
          variant="secondary"
          size="sm"
          onClick={() => onOpenRun(run)}
        />
        {run.status === "blocked" && (
          <Button label="Retry" variant="secondary" size="sm" onClick={() => onRetryRun(run)} />
        )}
        <Button label="Run now" variant="primary" size="sm" isDisabled={busy} onClick={onRunNow} />
        {/* A problem a person has dealt with has to be able to stop asking.
            This records that they looked; it never rewrites what happened. */}
        <Button
          label="Mark as seen"
          variant="ghost"
          size="sm"
          onClick={() => onAcknowledgeRun(run)}
        />
      </div>
    </div>
  );
}

type RunFilter = "all" | "active" | "attention" | "stopped";

function RunsTab({
  loop,
  runs,
  hasMore,
  loadingMore,
  onLoadMore,
  onOpenRun,
  onOpenReport,
  onStopRun,
  onRetryRun,
}: {
  loop: LoopView;
  runs: LoopRun[];
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onOpenRun: (run: LoopRun) => void;
  onOpenReport: (run: LoopRun) => void;
  onStopRun: (run: LoopRun) => void;
  onRetryRun: (run: LoopRun) => void;
}): React.JSX.Element {
  const [filter, setFilter] = useState<RunFilter>("all");
  const visible = useMemo(
    () =>
      runs.filter((run) => {
        switch (filter) {
          case "active":
            return !isTerminal(run) && !runNeedsAttention(run);
          case "attention":
            return runNeedsAttention(run);
          case "stopped":
            return run.status === "stopped";
          default:
            return true;
        }
      }),
    [runs, filter],
  );

  if (runs.length === 0) {
    return (
      <div className="rounded-card border border-border bg-card/40 px-4 py-10 text-center">
        <p className="text-[12.5px] text-foreground">No Runs yet.</p>
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          {loop.nextDueAtMs
            ? `The first Run is scheduled for ${formatMoment(loop.nextDueAtMs)}.`
            : "Choose Run now to start one."}
        </p>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-2 flex items-center gap-0.5" role="tablist" aria-label="Filter Runs">
        {(
          [
            ["all", "All"],
            ["active", "Active"],
            ["attention", "Needs attention"],
            ["stopped", "Stopped"],
          ] as Array<[RunFilter, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={filter === id}
            className={`h-7 rounded-sm px-2.5 text-[11.5px] outline-none transition-colors duration-(--duration-fast) focus-visible:bg-accent ${
              filter === id
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <ul className="overflow-hidden rounded-card border border-border bg-card/40">
        {visible.map((run) => (
          <RunRow
            key={run.id}
            run={run}
            detailed
            onOpenRun={onOpenRun}
            onOpenReport={onOpenReport}
            onStopRun={onStopRun}
            onRetryRun={onRetryRun}
          />
        ))}
        {visible.length === 0 && (
          <li className="px-4 py-4 text-[12.5px] text-muted-foreground">
            No Runs match this filter.
          </li>
        )}
      </ul>
      {/* History is paged. Without this, a Loop that has run nightly for two
          months simply stopped at whatever the first page held, with nothing
          on screen saying there was more. */}
      {hasMore && (
        <div className="mt-2 flex justify-center">
          <Button
            label={loadingMore ? "Loading…" : "Show older Runs"}
            variant="secondary"
            size="sm"
            isDisabled={loadingMore}
            onClick={onLoadMore}
          />
        </div>
      )}
    </div>
  );
}

/**
 * One Run.
 *
 * The row is deliberately not a click target: it carries explicit actions, and
 * a row that also activated would make it ambiguous which one a person used.
 */
function RunRow({
  run,
  detailed,
  onOpenRun,
  onOpenReport,
  onStopRun,
  onRetryRun,
}: {
  run: LoopRun;
  detailed?: boolean;
  onOpenRun: (run: LoopRun) => void;
  onOpenReport: (run: LoopRun) => void;
  onStopRun?: (run: LoopRun) => void;
  onRetryRun?: (run: LoopRun) => void;
}): React.JSX.Element {
  const meta = runStatusMeta(run.status);
  return (
    <li className="flex items-center gap-3 border-b border-border px-3.5 py-1.5 last:border-b-0">
      <span className="min-w-0 flex-1">
        <StatePill variant={meta.variant} label={meta.label} quiet />
        <span className="mt-0.5 flex min-w-0 items-center text-[11.5px] text-muted-foreground">
          <span className="truncate">
            {formatMoment(run.startedAtMs ?? run.scheduledForMs ?? run.createdAtMs)}
          </span>
          <Dot />
          <span className="truncate">{triggerLabel(run.triggerKind)}</span>
          {detailed && (
            <>
              <Dot />
              <span className="truncate">{formatElapsed(run)}</span>
            </>
          )}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1">
        <OpenAction run={run} onOpenRun={onOpenRun} onOpenReport={onOpenReport} />
        {onRetryRun && run.status === "blocked" && (
          <RowAction label="Retry" onSelect={() => onRetryRun(run)} />
        )}
        {onStopRun && canCancel(run) && (
          <RowAction label="Cancel run" onSelect={() => onStopRun(run)} />
        )}
      </span>
    </li>
  );
}

/**
 * Queued and Preparing rows say what they are waiting for instead of offering an
 * Open that would go nowhere. An action that does nothing teaches a person to
 * distrust the ones that do.
 */
function OpenAction({
  run,
  onOpenRun,
  onOpenReport,
}: {
  run: LoopRun;
  onOpenRun: (run: LoopRun) => void;
  onOpenReport: (run: LoopRun) => void;
}): React.JSX.Element {
  if (run.status === "queued") {
    return (
      <span className="text-[11.5px] text-muted-foreground">
        {reasonText(run.reasonCode) ?? "Waiting"}
      </span>
    );
  }
  if (run.status === "preparing") {
    return (
      <span className="text-[11.5px] text-muted-foreground">
        Preparing…
      </span>
    );
  }
  if (run.status === "failed") {
    return (
      <span className="text-[11.5px] text-muted-foreground">
        {reasonText(run.reasonCode) ?? "Could not start"}
      </span>
    );
  }
  return (
    <>
      <RowAction label="Open" onSelect={() => onOpenRun(run)} />
      <RowAction label="Report" onSelect={() => onOpenReport(run)} />
    </>
  );
}

function RowAction({
  label,
  onSelect,
}: {
  label: string;
  onSelect: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="rounded-sm px-2 py-1 text-[11.5px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted"
      onClick={onSelect}
    >
      {label}
    </button>
  );
}

function isTerminal(run: LoopRun): boolean {
  return (
    run.status === "failed" ||
    run.status === "time_limit_exceeded" ||
    run.status === "stopped"
  );
}

/** Preparing is the one state that owns in-flight filesystem work, so it is not
 *  cancellable: stopping it would abandon a half-created worktree. */
function canCancel(run: LoopRun): boolean {
  return (
    run.status === "queued" || run.status === "ready" || run.status === "blocked"
  );
}
