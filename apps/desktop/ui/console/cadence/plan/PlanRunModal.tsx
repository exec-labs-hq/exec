/**
 * Run is implementation-only.
 *
 * The dialog used to ask whether the person wanted implementation or an AI
 * review, which gave review two entry points and made Run ambiguous. AI review
 * now has one home in the plan rail, so Run is a single compact confirmation
 * with one primary action and one requirement sentence.
 */
import { useId } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { FastForwardGlyph } from "../../../shared/icons.js";
import { Modal } from "../../modals/Modal.js";

export function PlanRunModal({
  open,
  hasAgentSelection,
  canPrepareImplementation,
  isSubmitting,
  error,
  onClose,
  onConfigureAgent,
  onSubmit,
}: {
  open: boolean;
  hasAgentSelection: boolean;
  canPrepareImplementation: boolean;
  isSubmitting: boolean;
  error: string | null;
  onClose: () => void;
  onConfigureAgent: () => void;
  onSubmit: () => void;
}): React.JSX.Element {
  const requirementsId = useId();
  const canContinue = hasAgentSelection && canPrepareImplementation;

  return (
    <Modal
      open={open}
      title="Run this plan"
      subtitle="Start implementation from the confirmed plan."
      onClose={onClose}
      onSubmit={onSubmit}
      busy={isSubmitting}
      width={480}
      footer={(
        <div className="flex items-center justify-end gap-2">
          <Button label="Cancel" variant="secondary" size="sm" onClick={onClose} />
          <Button
            type="submit"
            label="Implement end to end"
            variant="primary"
            size="sm"
            isDisabled={!canContinue || isSubmitting}
            endContent={<Icon icon={FastForwardGlyph} size="xsm" color="inherit" />}
          />
        </div>
      )}
    >
      <p className="type-caption leading-[1.5] text-muted-foreground" aria-describedby={requirementsId}>
        Exec confirms the latest plan, creates an isolated worktree, and starts a coding
        session there. Nothing in this plan changes until that session proposes an edit.
      </p>
      <div id={requirementsId} className="mt-3 rounded-sm bg-muted/50 px-3 py-2.5 type-caption text-muted-foreground">
        {error ? (
          <span role="alert" className="text-danger">{error}</span>
        ) : (
          <span aria-live="polite">
            {!hasAgentSelection ? (
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>Choose an agent in Plan with AI before running this plan.</span>
                <button
                  type="button"
                  onClick={onConfigureAgent}
                  className="font-medium text-foreground underline-offset-2 transition-colors duration-(--duration-fast) hover:underline"
                >
                  Choose agent
                </button>
              </span>
            ) : !canPrepareImplementation ? (
              "Prepare this plan for editing before starting implementation."
            ) : (
              "The implementation workspace will use the latest confirmed plan."
            )}
          </span>
        )}
      </div>
    </Modal>
  );
}
