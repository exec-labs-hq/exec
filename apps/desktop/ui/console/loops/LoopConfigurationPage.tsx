/**
 * Defining a Loop: four panels, in the order a person thinks in.
 *
 * What it is, when it runs, how long it may take, and where it runs. Grouping
 * is what carries the hierarchy: an unbroken column of labelled fields makes
 * every field equally important, which is the same as none of them being.
 *
 * Two rules shape the content. It shows only guardrails that are actually
 * enforced, so there is no budget, no skills picker, and no reviewer here:
 * presenting a control that does nothing is worse than not offering it. And it
 * shows the next Run as soon as there is enough to compute one, because that
 * preview is the strongest validation this form has - a person sees immediately
 * whether they meant 01:00 in their own timezone or somebody else's.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Selector } from "@astryxdesign/core/Selector";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";
import type {
  LoopDefinitionInput,
  LoopSchedule,
  LoopType,
  LoopView,
} from "../../shared/loop-types.js";
import { ALL_WEEKDAYS } from "../../shared/loop-types.js";
import type { Repository } from "../workspace-model.js";
import { Icon } from "@astryxdesign/core/Icon";
import { XGlyph } from "../../shared/icons.js";
import {
  LoopsHeader,
  LoopsScreen,
  NARROW_COLUMN,
  Panel,
  PanelRow,
} from "./loop-surfaces.js";
import { SchedulePicker } from "./SchedulePicker.js";
import {
  TRIGGERS,
  formatDuration,
  hasWeekday,
  type TriggerMeta,
} from "./loop-ui.js";

/** Bounded choices, plus the honest note that this is a limit and not a budget. */
const TIME_LIMITS = [900, 1800, 3600, 7200, 14_400, 28_800];

export interface LoopDraft {
  name: string;
  projectId: string;
  objective: string;
  type: LoopType;
  schedule: LoopSchedule;
  maxRunSeconds: number;
}

/** A new Loop starts daily at 09:00 in the reader's own timezone, which is the
 *  only timezone we can honestly guess. */
export function emptyDraft(projectId = "", objective = ""): LoopDraft {
  return {
    name: "",
    projectId,
    objective,
    type: "goal",
    schedule: {
      localTime: "09:00",
      weekdays: ALL_WEEKDAYS,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    },
    maxRunSeconds: 7200,
  };
}

export function draftFromLoop(loop: LoopView): LoopDraft {
  return {
    name: loop.name,
    projectId: loop.projectId,
    objective: loop.objective,
    type: loop.type,
    schedule: loop.schedule ?? emptyDraft().schedule,
    maxRunSeconds: loop.maxRunSeconds,
  };
}

export function toDefinition(draft: LoopDraft): LoopDefinitionInput {
  return {
    projectId: draft.projectId,
    name: draft.name.trim(),
    objective: draft.objective.trim(),
    type: draft.type,
    schedule: draft.type === "scheduled" ? draft.schedule : null,
    maxRunSeconds: draft.maxRunSeconds,
  };
}

/**
 * The same rule the native layer and the API both enforce, stated here so the
 * person is told before they save rather than after.
 *
 * A Run holds its Loop's only active place until it ends. If the limit is at
 * least as long as the gap between occurrences, the next occurrence can never
 * start, and the Loop silently skips forever.
 */
export function shortestIntervalSeconds(weekdays: number): number {
  const DAY = 24 * 60 * 60;
  if (weekdays < 1 || weekdays > ALL_WEEKDAYS) return 0;
  let shortest = 7;
  for (let from = 0; from < 7; from += 1) {
    if (!hasWeekday(weekdays, from)) continue;
    for (let gap = 1; gap <= 7; gap += 1) {
      if (hasWeekday(weekdays, (from + gap) % 7)) {
        shortest = Math.min(shortest, gap);
        break;
      }
    }
  }
  return shortest * DAY;
}

/**
 * Every reason this draft cannot be saved.
 *
 * The schedule controls cannot express a malformed time or an unknown zone, but
 * the checks stay: a draft can arrive from a record written before those
 * controls existed, and the store would refuse it either way.
 */
export function draftProblem(draft: LoopDraft): string | null {
  if (!draft.name.trim()) return "Give this Loop a name.";
  if (!draft.projectId) return "Choose a Project.";
  if (!draft.objective.trim()) return "Describe what this Loop should do.";
  if (draft.type === "scheduled") {
    if (draft.schedule.weekdays === 0) return "Choose at least one day.";
    if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(draft.schedule.localTime)) {
      return "Enter a time as HH:MM.";
    }
    if (draft.maxRunSeconds >= shortestIntervalSeconds(draft.schedule.weekdays)) {
      return "Shorten the time limit so a Run finishes before the next one is due.";
    }
  }
  return null;
}

interface LoopConfigurationProps {
  heading: string;
  submitLabel: string;
  draft: LoopDraft;
  projects: Repository[];
  busy: boolean;
  error: string | null;
  /**
   * Editing an existing Loop rather than defining a new one.
   *
   * A Loop keeps the trigger it was created with: a Goal Loop and a scheduled
   * Loop admit Runs at different moments, and the Runs already in the history
   * were produced under one of those meanings. Offering the choice here and
   * discarding it on save - which is what happened before - showed a person a
   * form that had quietly ignored half of what they picked.
   */
  editing?: boolean;
  onChange: (draft: LoopDraft) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

export function LoopConfigurationPage({
  heading,
  submitLabel,
  draft,
  projects,
  busy,
  error,
  editing = false,
  onChange,
  onSubmit,
  onCancel,
  presentation = "page",
}: LoopConfigurationProps & {
  presentation?: "page" | "drawer";
}): React.JSX.Element {
  const problem = draftProblem(draft);
  const [showProblem, setShowProblem] = useState(false);
  // A problem the person has already fixed should stop being shouted about.
  useEffect(() => {
    if (!problem) setShowProblem(false);
  }, [problem]);

  const projectOptions = useMemo(
    () => projects.map((project) => ({ value: project.id, label: project.name })),
    [projects],
  );

  const update = (patch: Partial<LoopDraft>): void => onChange({ ...draft, ...patch });

  const form = (
      <div className={`${NARROW_COLUMN} ${presentation === "drawer" ? "py-6" : ""}`}>
        <LoopsHeader
          eyebrow={
            <>
              <button
                type="button"
                className="rounded-sm outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground"
                onClick={onCancel}
              >
                Loops
              </button>
              <span aria-hidden="true" className="text-muted-foreground/50">
                /
              </span>
              <span>{heading}</span>
            </>
          }
          title={heading}
          subtitle="One objective, one Project, one bounded Run at a time."
        />

        <div className="space-y-3">
          <Panel title="Definition" hint="What this Loop is for, and where it runs.">
            <PanelRow label="Name" htmlFor="loop-name" stacked>
              <TextInput
                id="loop-name"
                label="Name"
                isLabelHidden
                size="sm"
                placeholder="Dependency drift"
                value={draft.name}
                onChange={(value) => update({ name: value })}
              />
            </PanelRow>
            {/* The Project is fixed once a Loop exists, for the same reason
                the trigger is: its Runs, their workspaces, and their reports
                all live in that repository. The selector used to stay live
                while editing and the change was dropped on save, which showed
                a person a Project they had not saved. */}
            <PanelRow
              label="Project"
              hint={editing ? "A Loop stays with the Project it was created for." : undefined}
              control={
                editing ? (
                  <span className="text-[12.5px] text-muted-foreground">
                    {projectOptions.find((option) => option.value === draft.projectId)?.label ??
                      "This Project is not on this computer"}
                  </span>
                ) : (
                  <div className="quiet-selector w-[240px]">
                    <Selector
                      label="Project"
                      isLabelHidden
                      size="sm"
                      value={draft.projectId}
                      onChange={(value) => update({ projectId: value })}
                      options={projectOptions}
                    />
                  </div>
                )
              }
            />
            <PanelRow
              label="Objective"
              hint="Describe the outcome, not the steps. Every Run starts from this."
              htmlFor="loop-objective"
              stacked
            >
              <TextArea
                id="loop-objective"
                label="Objective"
                isLabelHidden
                placeholder="Compare every direct dependency against its latest release and flag anything with a breaking change."
                rows={4}
                value={draft.objective}
                onChange={(value) => update({ objective: value })}
              />
            </PanelRow>
          </Panel>

          {/* The three ways a Loop can start, as three explicit choices.
              A person has to be able to see that Exec offers a Loop that waits
              for them, a Loop that keeps its own clock, and a Loop that reacts
              to something else - and which of the three they have picked. */}
          <Panel
            title="Trigger"
            hint={
              editing
                ? "A Loop keeps the trigger it was created with."
                : "What starts a Run of this Loop."
            }
          >
            {/* While editing, only the chosen trigger is shown. Three cards
                with two of them disabled would be three controls answering a
                question that is already settled. */}
            <div
              className={`grid gap-2 p-2.5 ${editing ? "" : "sm:grid-cols-3"}`}
              role={editing ? undefined : "radiogroup"}
              aria-label={editing ? undefined : "Trigger"}
            >
              {TRIGGERS.filter((trigger) => !editing || draft.type === trigger.id).map(
                (trigger) => (
                  <TriggerChoiceCard
                    key={trigger.id}
                    trigger={trigger}
                    selected={draft.type === trigger.id}
                    fixed={editing}
                    onSelect={
                      trigger.unavailable || editing
                        ? undefined
                        : () => update({ type: trigger.id as LoopType })
                    }
                  />
                ),
              )}
            </div>
            {draft.type === "scheduled" && (
              <div className="border-t border-border">
                <SchedulePicker
                  schedule={draft.schedule}
                  onChange={(schedule) => update({ schedule })}
                />
              </div>
            )}
          </Panel>

          {/* Where a Run may work and how long it has are one question, not
              two. Two panels of one row each gave a single fact the weight of
              a section and made the form look longer than it is. */}
          <Panel
            title="Run policy"
            hint="A Run holds this Loop's place until it finishes or reaches its limit."
          >
            <PanelRow
              label="Runs on"
              hint="This computer must be awake and Exec must be running for a Run to start."
              control={
                <span className="text-[12px] text-foreground">This computer</span>
              }
            />
            <PanelRow
              label="Time limit"
              hint="Reaching the limit ends the Run and keeps its workspace and report."
              control={
                <div className="quiet-selector w-[160px]">
                  <Selector
                    label="Time limit per Run"
                    isLabelHidden
                    size="sm"
                    value={String(draft.maxRunSeconds)}
                    onChange={(value) => update({ maxRunSeconds: Number(value) })}
                    options={TIME_LIMITS.map((seconds) => ({
                      value: String(seconds),
                      label: formatDuration(seconds),
                    }))}
                  />
                </div>
              }
            />
          </Panel>

          {(showProblem && problem) || error ? (
            <p className="text-[11.5px] text-destructive" role="alert">
              {error ?? problem}
            </p>
          ) : null}

          {/* One pair of actions, at the end of the form, where a person is
              when they have finished filling it in. A duplicate pair in the
              header would be two answers to one question. */}
          <div className="flex items-center justify-end gap-2 pt-1">
            <Button label="Cancel" variant="secondary" size="sm" onClick={onCancel} />
            <Button
              label={submitLabel}
              variant="primary"
              size="sm"
              isDisabled={busy}
              onClick={() => {
                if (problem) {
                  setShowProblem(true);
                  return;
                }
                onSubmit();
              }}
            />
          </div>
        </div>
      </div>
  );

  if (presentation === "drawer") return form;
  return <LoopsScreen>{form}</LoopsScreen>;
}

/**
 * New Loop configuration stays beside the page that launched it.
 *
 * The drawer is modal for input but contextual visually: the Loops home stays
 * visible beneath the scrim, while focus and scrolling belong only to the
 * draft until it is closed.
 */
export function LoopConfigurationDrawer(
  props: LoopConfigurationProps,
): React.JSX.Element {
  const { heading, onCancel } = props;
  const panel = useRef<HTMLElement>(null);
  const closeTimer = useRef<number | null>(null);
  const closing = useRef(false);
  const [open, setOpen] = useState(false);

  const finishClose = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    setOpen(false);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    closeTimer.current = window.setTimeout(onCancel, reduced ? 0 : 320);
  }, [onCancel]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const frame = window.requestAnimationFrame(() => {
      setOpen(true);
      window.requestAnimationFrame(() => {
        panel.current?.querySelector<HTMLInputElement>("#loop-name")?.focus();
      });
    });

    return () => {
      window.cancelAnimationFrame(frame);
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      previous?.focus();
    };
  }, []);

  return (
    <div className="absolute inset-0 z-[60] flex justify-end overflow-hidden">
      <div
        aria-hidden="true"
        className={`absolute inset-0 bg-background/70 transition-opacity duration-(--duration-medium) ${
          open ? "opacity-100" : "opacity-0"
        }`}
        onClick={finishClose}
      />
      <aside
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={heading}
        className={`relative h-full w-full max-w-[620px] overflow-auto border-l border-border bg-background shadow-floating transition-transform duration-(--duration-dock) ease-emphasized ${
          open ? "translate-x-0" : "translate-x-full"
        }`}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            finishClose();
            return;
          }
          if (event.key !== "Tab") return;
          const focusable = [
            ...event.currentTarget.querySelectorAll<HTMLElement>(
              'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          ];
          if (focusable.length === 0) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        <button
          type="button"
          aria-label="Close Loop configuration"
          className="absolute right-3 top-3 z-10 flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted"
          onClick={finishClose}
        >
          <Icon icon={XGlyph} size="xsm" color="inherit" />
        </button>
        <LoopConfigurationPage
          {...props}
          presentation="drawer"
          onCancel={finishClose}
        />
      </aside>
    </div>
  );
}

/**
 * One trigger, as a choice a person can compare against the other two.
 *
 * The unavailable one is shown and labelled rather than hidden. Hiding it would
 * make Exec look like it has two kinds of Loop forever; disabling it silently
 * would look like a bug.
 */
function TriggerChoiceCard({
  trigger,
  selected,
  fixed = false,
  onSelect,
}: {
  trigger: TriggerMeta;
  selected: boolean;
  /** Shown as the settled answer rather than as one of several choices. */
  fixed?: boolean;
  onSelect?: () => void;
}): React.JSX.Element {
  const unavailable = trigger.unavailable === true;
  if (fixed) {
    return (
      <div className="flex flex-col rounded-sm border border-border bg-muted/40 p-2.5 text-left">
        <span className="flex items-center gap-2">
          <span className="text-muted-foreground">
            <Icon icon={trigger.glyph} size="xsm" color="inherit" />
          </span>
          <span className="text-[12px] font-medium text-foreground">{trigger.label}</span>
        </span>
        <span className="mt-1 text-[11px] leading-5 text-muted-foreground">
          {trigger.description}
        </span>
      </div>
    );
  }
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      aria-disabled={unavailable}
      className={`flex flex-col rounded-sm border p-2.5 text-left outline-none transition-colors duration-(--duration-fast) ${
        selected
          ? "border-primary bg-primary/10"
          : "border-border bg-background hover:border-border-strong focus-visible:border-border-strong"
      } ${unavailable ? "cursor-not-allowed opacity-55" : ""}`}
      onClick={() => {
        if (!unavailable) onSelect?.();
      }}
    >
      <span className="flex items-center gap-2">
        <span className={selected ? "text-primary" : "text-muted-foreground"}>
          <Icon icon={trigger.glyph} size="xsm" color="inherit" />
        </span>
        <span className="text-[12px] font-medium text-foreground">{trigger.label}</span>
        {unavailable && (
          <span className="ml-auto rounded-sm bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
            Coming soon
          </span>
        )}
      </span>
      <span className="mt-1 text-[11px] leading-5 text-muted-foreground">
        {trigger.description}
      </span>
    </button>
  );
}
