/**
 * Choosing one to three reviewers.
 *
 * Shared by the plan rail and the workspace panel because "who reviews this" is
 * one decision with one set of rules, and two copies would drift into
 * disagreeing about what a duplicate is.
 *
 * The layout is deliberately quiet: a row is a label, two joined selectors, and
 * a remove affordance that appears only when removing is possible. There is no
 * card around a row - repeated rows in a 300px rail need to read as a list, not
 * as a stack of panels.
 */
import { Icon } from "@astryxdesign/core/Icon";
import { EndGlyph, NewGlyph } from "../../shared/icons.js";
import type {
  HarnessInventoryItem,
  HarnessModel,
} from "../../../../../packages/core/src/harness-host/protocol.js";
import { PlanSelect } from "../cadence/plan/PlanSelect.js";
import {
  MAX_REVIEWERS,
  duplicateIndices,
  type ReviewerChoice,
} from "./reviewer-selection.js";

export function ReviewerPicker({
  choices,
  agents,
  modelsFor,
  isDisabled = false,
  onChange,
  onAdd,
  onRemove,
}: {
  choices: readonly ReviewerChoice[];
  agents: readonly HarnessInventoryItem[];
  /** Models known for one agent. Empty while its catalog is still loading. */
  modelsFor: (harnessId: string) => readonly HarnessModel[];
  isDisabled?: boolean;
  onChange: (index: number, next: ReviewerChoice) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
}): React.JSX.Element {
  const duplicates = duplicateIndices(choices);
  const agentOptions = agents.map((agent) => ({
    value: agent.harnessId,
    label: agent.displayName,
  }));

  return (
    <div className="flex flex-col gap-2">
      {choices.map((choice, index) => {
        const models = modelsFor(choice.harnessId);
        const isDuplicate = duplicates.has(index);
        return (
          <div key={`${index}-${choice.harnessId}`} className="min-w-0">
            <div className="flex h-4 items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate type-micro text-muted-foreground">
                Reviewer {index + 1}
              </span>
              {choices.length > 1 && (
                <button
                  type="button"
                  aria-label={`Remove reviewer ${index + 1}`}
                  disabled={isDisabled}
                  onClick={() => onRemove(index)}
                  className="grid h-4 w-4 shrink-0 place-items-center rounded-compact-control text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-50"
                >
                  <Icon icon={EndGlyph} size="xsm" color="inherit" />
                </button>
              )}
            </div>
            {/* The two selectors are visually joined: one reviewer is one
                decision, and separating them invites reading the model as a
                setting that applies to everything. */}
            <div
              className={
                // `items-stretch` plus `overflow-hidden` is what lets the divider
                // run the full height and each half's hover meet the border
                // cleanly instead of floating inside it.
                "mt-0.5 flex min-w-0 items-stretch overflow-hidden rounded-sm border transition-colors duration-(--duration-fast) "
                + (isDuplicate ? "border-danger/60" : "border-border")
              }
            >
              <div className="min-w-0 flex-1">
                <PlanSelect
                  label={`Reviewer ${index + 1} agent`}
                  value={choice.harnessId}
                  placeholder="Choose an agent"
                  isDisabled={isDisabled}
                  options={agentOptions}
                  onChange={(harnessId) => onChange(index, { harnessId, modelId: "" })}
                />
              </div>
              <span aria-hidden="true" className="w-px shrink-0 self-stretch bg-border" />
              <div className="min-w-0 flex-1">
                <PlanSelect
                  label={`Reviewer ${index + 1} model`}
                  value={choice.modelId}
                  placeholder="Default model"
                  isDisabled={isDisabled || !choice.harnessId}
                  // The model sits on the right edge of a 300px rail, so its
                  // list grows inwards rather than off the panel.
                  align="end"
                  options={models.map((model) => ({ value: model.id, label: model.displayName }))}
                  onChange={(modelId) => onChange(index, { ...choice, modelId })}
                />
              </div>
            </div>
            {isDuplicate && (
              <p role="alert" className="mt-0.5 type-micro text-danger">
                Choose a different reviewer.
              </p>
            )}
          </div>
        );
      })}

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={isDisabled || choices.length >= MAX_REVIEWERS || agents.length === 0}
          onClick={onAdd}
          className="flex h-6 items-center gap-1 rounded-compact-control px-1 type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) enabled:hover:bg-muted enabled:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-50"
        >
          <Icon icon={NewGlyph} size="xsm" color="inherit" />
          <span>Add reviewer</span>
        </button>
        <span className="min-w-0 flex-1 truncate text-right type-micro text-muted-foreground">
          Up to {MAX_REVIEWERS}
        </span>
      </div>
    </div>
  );
}
