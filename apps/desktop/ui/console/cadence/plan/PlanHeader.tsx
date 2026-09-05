/**
 * Plan location, one status slot, one primary action.
 *
 * The header no longer repeats the plan's title. The document's own `# ` line
 * is the title, written in the file and editable there; printing it again in
 * chrome directly above itself gave every plan two titles, one of which was a
 * lie the moment someone edited the other. What is left is the breadcrumb the
 * title cannot express: which repository, and which plan key.
 *
 * The slot is a fixed-height line that shows exactly one message, chosen by a
 * stated precedence. The old header rendered every state it knew about at once,
 * which made the title jitter as states came and went.
 *
 * The band is 52px: enough for the action cluster and the status line beneath
 * it, and no more. It was 58px when it was the only chrome above the document;
 * with the mode strip below it, the slack between Run and the first line of the
 * plan was the most visible thing on the page.
 */
import { Icon } from "@astryxdesign/core/Icon";
import { LoadingIndicator } from "../../../shared/LoadingIndicator.js";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { FastForwardGlyph } from "../../../shared/icons.js";
import type { RemotePlan } from "../../../shared/plan-types.js";
import type { DraftState, PublishState } from "./plan-status.js";

type Slot = { text: string; tone: string; loading?: boolean; action?: { label: string; onClick: () => void } };

/** Confirmation and Run share the same single-action admission window. */
export function canConfirmPlan(
  hasOrganization: boolean,
  hasBinding: boolean,
  isPublishing: boolean,
  isRunSubmitting: boolean,
): boolean {
  return hasOrganization && hasBinding && !isPublishing && !isRunSubmitting;
}

/**
 * Exactly one message, in a stated order. A failure always outranks progress,
 * and progress always outranks a steady-state observation.
 */
function statusSlot(
  publish: PublishState,
  draft: DraftState,
  hasBinding: boolean,
  contentDrift: boolean,
  onRetryIndex: () => void,
): Slot | null {
  if (publish.kind === "error") return { text: publish.message, tone: "text-danger" };
  if (draft.kind === "conflict") return { text: draft.message, tone: "text-danger" };
  if (publish.kind === "publishing") return { text: "Confirming…", tone: "text-muted-foreground" };
  if (publish.kind === "index_pending") {
    return {
      text: "Saved to disk · indexing pending",
      tone: "text-warning",
      action: { label: "Retry", onClick: onRetryIndex },
    };
  }
  if (draft.kind === "saving") return { text: "Saving", tone: "text-muted-foreground", loading: true };
  if (draft.kind === "saved") return { text: "Saved", tone: "text-muted-foreground" };
  if (publish.kind === "confirmed") return { text: "Confirmed", tone: "text-success" };
  if (!hasBinding) return { text: "Confirmed snapshot · read-only", tone: "text-muted-foreground" };
  if (contentDrift) {
    return { text: "Local draft differs from the confirmed plan", tone: "text-muted-foreground" };
  }
  return null;
}

export function PlanHeader({
  plan,
  publish,
  draft,
  hasBinding,
  hasOrganization,
  contentDrift,
  planKey,
  onConfirm,
  onRetryIndex,
  modeToggle,
  contents,
  canRun,
  runTooltip,
  isRunSubmitting,
  onRun,
}: {
  plan: RemotePlan;
  publish: PublishState;
  draft: DraftState;
  hasBinding: boolean;
  hasOrganization: boolean;
  contentDrift: boolean;
  /** The plan's short human key, e.g. `EX-4KQ2`. */
  planKey: string;
  onConfirm: () => void;
  onRetryIndex: () => void;
  /**
   * Reading or writing, in the cluster rather than in a strip of its own.
   *
   * A plan's strip has nothing else in it while reading - no file name, no
   * Save, no formatting - so a row held open for one control was a band of
   * empty space above every plan. Here it also lines up with Confirm and Run
   * on the one right edge this surface has.
   */
  modeToggle?: React.ReactNode;
  /** Navigation for windows too narrow to show the rail. Absent otherwise. */
  contents?: React.ReactNode;
  canRun: boolean;
  runTooltip: string;
  /** Block confirmation while a Run admission pins one exact revision. */
  isRunSubmitting: boolean;
  onRun: () => void;
}): React.JSX.Element {
  const slot = statusSlot(publish, draft, hasBinding, contentDrift, onRetryIndex);
  const isPublishing = publish.kind === "publishing";
  const canConfirm = canConfirmPlan(hasOrganization, hasBinding, isPublishing, isRunSubmitting);
  // One sentence per refusal, so the icon-only action never leaves a person
  // guessing why nothing happened.
  const confirmTooltip = isPublishing
    ? "Confirming…"
    : isRunSubmitting
      ? "A plan action is already in progress."
    : !hasBinding
      ? "Choose Plan with AI to prepare this plan for editing."
      : "Confirm plan";
  return (
    <header className="grid h-[52px] shrink-0 grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_auto] content-center gap-x-3 px-5">
      {/* Location, not title. The document owns the title. */}
      <p className="flex min-w-0 items-center gap-1.5 self-center type-button text-muted-foreground">
        <span className="truncate">{plan.repositoryName}</span>
        <span aria-hidden="true" className="opacity-50">/</span>
        <span className="shrink-0 type-mono text-foreground">{planKey}</span>
      </p>
      {/* One compact action cluster: clear of the breadcrumb and easy to scan. */}
      <div className="col-start-2 row-start-1 flex shrink-0 self-center items-center gap-1">
        {/* The one bordered control in a cluster of quiet text actions, so it
            gets a little more room than the 4px that separates the rest. */}
        {modeToggle && <div className="mr-1.5 flex items-center">{modeToggle}</div>}
        {contents}
        {/* Confirm is a considered, occasional decision, so it reads as a
            named action rather than a glyph a person has to hover to identify.
            Quiet, because Run is the one primary action on this surface. */}
        <Tooltip content={confirmTooltip} hasHoverIndication={false}>
          <button
            type="button"
            disabled={!canConfirm}
            onClick={onConfirm}
            className="flex h-7 items-center gap-1.5 rounded-compact-control px-2 type-button text-muted-foreground transition-colors duration-(--duration-fast) enabled:hover:bg-muted enabled:hover:text-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            {isPublishing && <LoadingIndicator size="sm" label="Confirming plan" visuallyHidden />}
            <span>Confirm</span>
          </button>
        </Tooltip>
        <Tooltip content={runTooltip} hasHoverIndication={false}>
          <button
            type="button"
            aria-label="Run plan"
            disabled={!canRun}
            onClick={onRun}
            className="flex h-7 items-center gap-1 rounded-compact-control bg-primary px-2 type-button text-primary-foreground transition-[opacity,transform] duration-(--duration-fast) enabled:hover:opacity-90 enabled:active:scale-95 disabled:bg-muted disabled:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            <span>Run</span>
            <Icon icon={FastForwardGlyph} size="xsm" color="inherit" />
          </button>
        </Tooltip>
      </div>
      {/* Fixed height: the title and actions must not move as messages come and go. */}
      <div className="col-start-1 row-start-2 flex h-4 min-w-0 items-center gap-1.5 type-micro">
        {slot?.loading && <LoadingIndicator size="sm" label="Saving plan" visuallyHidden />}
        {slot && <span className={`truncate ${slot.tone}`}>{slot.text}</span>}
        {slot?.action && (
          <button
            type="button"
            onClick={slot.action.onClick}
            className="shrink-0 text-warning underline-offset-2 hover:underline"
          >
            {slot.action.label}
          </button>
        )}
      </div>
    </header>
  );
}
