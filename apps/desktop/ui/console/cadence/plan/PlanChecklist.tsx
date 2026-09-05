/**
 * The one read-only checklist presentation shared by the Plan Canvas rail and
 * the workspace Plan panel.
 *
 * Task state comes from confirmed sub-plans, which the coding agent updates
 * through the progress ingest path. This component deliberately has no task
 * actions, persistence, or IPC so neither surface can become a second writer.
 */
import { useId, useMemo, useState } from "react";
import { Icon } from "@astryxdesign/core/Icon";
import { ChevronDownGlyph, ChevronRightGlyph, TasksGlyph } from "../../../shared/icons.js";
import type { PlanWorkContext, RemoteSubPlan } from "../../../shared/plan-types.js";
import { SubPlanStatusGlyph } from "../plan-glyphs.js";
import { planWorkStatePhrase } from "../plan-work-context.js";
import { PlanRailEmpty } from "./PlanRailGroup.js";

export function PlanChecklist({
  subPlans,
  work = null,
  className = "",
  collapsible = true,
}: {
  /** Confirmed, harness-owned task truth. */
  subPlans: readonly RemoteSubPlan[];
  /** Current coding work, when this plan is active on this device. */
  work?: PlanWorkContext | null;
  className?: string;
  /** The workspace plan row already owns disclosure, so it renders one header. */
  collapsible?: boolean;
}): React.JSX.Element {
  const [open, setOpen] = useState(true);
  const [showCompleted, setShowCompleted] = useState(false);
  const contentId = useId();
  const ordered = useMemo(
    () => [...subPlans].sort((left, right) => left.position - right.position),
    [subPlans],
  );
  const done = ordered.filter((subPlan) => subPlan.status === "done").length;
  const currentId = work?.currentTask?.execTaskId ?? null;
  const nextId = work?.nextTask?.execTaskId ?? null;
  const current = currentId
    ? ordered.find((subPlan) => subPlan.execTaskId === currentId) ?? null
    : null;
  const next = nextId
    ? ordered.find((subPlan) => subPlan.execTaskId === nextId) ?? null
    : null;
  const excluded = new Set(
    [current?.execTaskId, next?.execTaskId].filter((id): id is string => id !== undefined),
  );
  const remaining = ordered.filter((subPlan) => !excluded.has(subPlan.execTaskId));
  const pending = remaining.filter((subPlan) => subPlan.status !== "done");
  const completed = remaining.filter((subPlan) => subPlan.status === "done");
  const content = ordered.length === 0 ? (
    <PlanRailEmpty>No checklist yet. Confirm the plan to create it.</PlanRailEmpty>
  ) : (
    <>
      <p className="pb-1 type-hint normal-case tracking-normal text-muted-foreground">
        Updated automatically as work is completed.
      </p>

      {current && (
        <TaskSection label="Current">
          <TaskRow
            subPlan={current}
            annotation={work ? `${work.agentLabel || "Agent"} · ${planWorkStatePhrase(work)}` : null}
          />
        </TaskSection>
      )}

      {next && (
        <TaskSection label="Next">
          <TaskRow subPlan={next} annotation={null} />
        </TaskSection>
      )}

      {pending.length > 0 && (
        <TaskSection label={current ? "Later" : undefined}>
          {pending.map((subPlan) => <TaskRow key={subPlan.id} subPlan={subPlan} annotation={null} />)}
        </TaskSection>
      )}

      {completed.length > 0 && (
        <div className="pt-1">
          <button
            type="button"
            aria-expanded={showCompleted}
            onClick={() => setShowCompleted((value) => !value)}
            className="flex min-h-7 w-full items-center gap-1.5 rounded-sm px-1.5 text-left type-caption text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
          >
            <Icon icon={showCompleted ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
            <span className="min-w-0 flex-1">Completed</span>
            <span className="tabular-nums type-hint normal-case tracking-normal">{completed.length}</span>
          </button>
          {showCompleted && (
            <div className="pt-0.5">
              {completed.map((subPlan) => <TaskRow key={subPlan.id} subPlan={subPlan} annotation={null} />)}
            </div>
          )}
        </div>
      )}
    </>
  );

  return (
    <section className={className}>
      {collapsible ? (
        <button
          type="button"
          aria-controls={contentId}
          aria-expanded={open}
          aria-label={`${open ? "Collapse" : "Expand"} checklist, ${done} of ${ordered.length} completed`}
          onClick={() => setOpen((value) => !value)}
          className="group flex h-8 w-full items-center gap-1.5 rounded-sm px-1.5 text-left type-caption font-medium text-foreground transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          <ChecklistHeader done={done} total={ordered.length} open={open} />
        </button>
      ) : (
        <div className="flex h-7 items-center gap-1.5 px-1.5 type-caption font-medium text-foreground">
          <ChecklistHeader done={done} total={ordered.length} />
        </div>
      )}

      {collapsible ? (
        <div
          id={contentId}
          aria-hidden={!open}
          inert={!open}
          className={
            "grid transition-[grid-template-rows] duration-(--duration-medium) ease-emphasized "
            + (open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")
          }
        >
          <div className="min-h-0 overflow-hidden">
            <div
              className={
                "pt-1 transition-opacity duration-(--duration-medium) "
                + (open ? "opacity-100" : "opacity-0")
              }
            >
              {content}
            </div>
          </div>
        </div>
      ) : (
        <div className="pt-1">{content}</div>
      )}
    </section>
  );
}

function ChecklistHeader({
  done,
  total,
  open,
}: {
  done: number;
  total: number;
  open?: boolean;
}): React.JSX.Element {
  return (
    <>
      <span aria-hidden="true" className="text-muted-foreground transition-colors duration-(--duration-fast) group-hover:text-foreground">
        <Icon icon={TasksGlyph} size="xsm" color="inherit" />
      </span>
      <span className="min-w-0 flex-1 truncate">Checklist</span>
      <span className="shrink-0 tabular-nums type-hint normal-case tracking-normal text-muted-foreground">
        {done} of {total}
      </span>
      {open !== undefined && (
        <span aria-hidden="true" className="text-muted-foreground transition-colors duration-(--duration-fast) group-hover:text-foreground">
          <Icon icon={open ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      )}
    </>
  );
}

function TaskSection({
  label,
  children,
}: {
  label?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className={label ? "pt-1.5" : ""}>
      {label && <p className="pb-0.5 type-hint text-muted-foreground">{label}</p>}
      {children}
    </div>
  );
}

function TaskRow({
  subPlan,
  annotation,
}: {
  subPlan: RemoteSubPlan;
  annotation: string | null;
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-2 px-1.5 py-1 type-caption">
      <SubPlanStatusGlyph status={subPlan.status} />
      <div className="min-w-0 flex-1">
        <p className="break-words leading-[1.45] text-foreground">{subPlan.title}</p>
        {annotation && (
          <p className="pt-0.5 type-hint normal-case tracking-normal text-muted-foreground">
            {annotation}
          </p>
        )}
        {subPlan.attention !== "none" && (
          <p className="pt-0.5 type-hint normal-case tracking-normal text-warning">
            {attentionCopy(subPlan.attention)}
          </p>
        )}
      </div>
    </div>
  );
}

function attentionCopy(attention: RemoteSubPlan['attention']): string {
  switch (attention) {
    case 'needs_evidence': return 'Needs evidence';
    case 'ambiguous_id': return 'Needs a clearer task reference';
    case 'orphaned': return 'Needs attention';
    case 'none': return '';
  }
}
