/**
 * The plan's one command bar: identity, formatting, status, and actions on a
 * single 44px line.
 *
 * The header no longer repeats the plan's title. The document's own `# ` line
 * is the title, written in the file and editable there; printing it again in
 * chrome directly above itself gave every plan two titles, one of which was a
 * lie the moment someone edited the other. What is left is the breadcrumb the
 * title cannot express: which repository, and which plan key.
 *
 * Everything lives on one row, vertically centred: the breadcrumb anchors the
 * left; while writing, the formatting controls follow it past a hairline
 * divider; the status and the actions sit at the right. There used to be a
 * separate formatting strip stacked under this band, which read as a wide
 * empty gap while reading and doubled the chrome while writing. One line
 * removes the gap and keeps the eye on a single edge.
 *
 * The status shows exactly one message, chosen by a stated precedence, and
 * truncates so it can never push the actions off the row.
 *
 * The action cluster is one quiet mode button, then Confirm, then Run. The
 * mode button is labelled with where it goes - Edit while reading, Preview
 * while writing - rather than a two-state pill, so there is one control in one
 * place instead of a segmented switch to read.
 */
import { Icon } from "@astryxdesign/core/Icon";
import { LoadingIndicator } from "../../../shared/LoadingIndicator.js";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { FastForwardGlyph, PlanGlyph } from "../../../shared/icons.js";
import { DocumentModeButton, MarkdownFormatControls, type DocumentMode } from "../../editor/DocumentToolbar.js";
import type { CanvasApi } from "../../editor/canvas/index.js";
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
  // The draft is editable and saves locally without a workspace; only Confirm
  // and Run need one. So the resting message states the missing connection
  // rather than claiming the document is read-only, which it is not.
  if (!hasBinding) return { text: "Not connected to a workspace", tone: "text-muted-foreground" };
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
  documentMode,
  onDocumentModeChange,
  canvas,
  formattingDisabled,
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
  /** Reading or writing. The one control that switches the document surface. */
  documentMode: DocumentMode;
  onDocumentModeChange: (mode: DocumentMode) => void;
  /** The editor the inline formatting controls act on while writing. */
  canvas: { current: CanvasApi | null };
  /** The document is not the person's to change right now. */
  formattingDisabled: boolean;
  /** Navigation for windows too narrow to show the rail. Absent otherwise. */
  contents?: React.ReactNode;
  canRun: boolean;
  runTooltip: string;
  /** Block confirmation while a Run admission pins one exact revision. */
  isRunSubmitting: boolean;
  onRun: () => void;
}): React.JSX.Element {
  const slot = statusSlot(publish, draft, hasBinding, contentDrift, onRetryIndex);
  const isWriting = documentMode === "developer";
  const isPublishing = publish.kind === "publishing";
  const canConfirm = canConfirmPlan(hasOrganization, hasBinding, isPublishing, isRunSubmitting);
  // One sentence per refusal, so the icon-only action never leaves a person
  // guessing why nothing happened.
  const confirmTooltip = isPublishing
    ? "Confirming…"
    : isRunSubmitting
      ? "A plan action is already in progress."
    : !hasBinding
      ? "Choose Plan with AI to connect a workspace, then confirm."
      : "Confirm plan";
  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
      {/* The plan's identity, the way Linear or Jira shows an issue: the short
          key alone, behind a small mark, not the repository path. The project
          is already named in the tab strip and the sidebar, so repeating it
          here only crowded the one thing this line needs to say. */}
      <div className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
        <Icon icon={PlanGlyph} size="xsm" color="inherit" />
        <span className="type-mono text-foreground">{planKey}</span>
      </div>

      {/* Formatting acts on the editor, so it joins the row only while writing,
          right after the identity behind a hairline divider. */}
      {isWriting && (
        <>
          <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" />
          <MarkdownFormatControls canvas={canvas} readOnly={formattingDisabled} />
        </>
      )}

      {/* Status and actions sit at the right. The status truncates so it can
          never push a button off the row; the actions never shrink. */}
      <div className="ml-auto flex min-w-0 items-center gap-2">
        {slot && (
          <span className="flex min-w-0 items-center gap-1.5 type-micro">
            {slot.loading && <LoadingIndicator size="sm" label="Saving plan" visuallyHidden />}
            <span className={`truncate ${slot.tone}`}>{slot.text}</span>
            {slot.action && (
              <button
                type="button"
                onClick={slot.action.onClick}
                className="shrink-0 text-warning underline-offset-2 hover:underline"
              >
                {slot.action.label}
              </button>
            )}
          </span>
        )}

        <div className="flex shrink-0 items-center gap-1">
          {/* The one control that switches reading and writing, shared with
              every other Markdown surface so it reads and behaves identically. */}
          <DocumentModeButton mode={documentMode} onChange={onDocumentModeChange} />
          {contents}
          {/* Confirm is a considered, occasional decision, so it reads as a
              named action rather than a glyph a person has to hover to identify.
              Quiet, because Run is the one primary action on this surface. */}
          <Tooltip content={confirmTooltip} hasHoverIndication={false}>
            <button
              type="button"
              disabled={!canConfirm}
              onClick={onConfirm}
              className="flex h-7 items-center gap-1.5 rounded-compact-control bg-muted px-2.5 type-button text-foreground transition-colors duration-(--duration-fast) enabled:hover:bg-muted-foreground/15 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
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
      </div>
    </header>
  );
}
