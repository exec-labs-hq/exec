/**
 * Plan implementation admission.
 *
 * The confirmed Markdown is materialized into an isolated, revision-keyed
 * snapshot before a coding session starts. This keeps the first durable prompt
 * bounded while keeping the editor's mutable plan draft out of the workspace.
 */
import type { RemotePlan } from "../../../shared/plan-types.js";
import { planSummaryLine } from "../plan-card-data.js";

export interface ConfirmedPlanSnapshot {
  planRevisionId: string;
  body: string;
}

export interface PlanImplementationRequest {
  plan: RemotePlan;
  confirmedPlanBody: string;
  confirmedPlanRevisionId: string;
  harnessId: string;
  modelId: string;
}

export function planImplementationDirectory(slug: string, planRevisionId: string): string {
  return `.exec/plans/${slug}/implementation-snapshots/${planRevisionId}/`;
}

export function planImplementationPath(slug: string, planRevisionId: string): string {
  return `${planImplementationDirectory(slug, planRevisionId)}plan.md`;
}

/** Where the agent records which task it is on. Untracked, unlike the task
 *  progress files, because it is run state rather than project data. */
export function planCurrentTaskPath(slug: string): string {
  return `.exec/plans/${slug}/progress/current-task`;
}

/**
 * The stable task ids in a confirmed plan, in document order.
 *
 * Reads the same durable `<!-- exec:task=id -->` markers the Plan Canvas and the
 * progress area use, so the prompt can enumerate exactly the ids the agent is
 * allowed to name. "Pick an id from the plan" is the ambiguity that produces
 * invalid declarations; a list removes it.
 */
export function planTaskIds(confirmedPlanBody: string): string[] {
  const seen = new Set<string>();
  for (const match of confirmedPlanBody.matchAll(/exec:task=([A-Za-z0-9._-]+)/g)) {
    const id = match[1];
    if (id) seen.add(id);
  }
  return [...seen];
}

/** Enough ids to remove the ambiguity, few enough that a long plan cannot
 *  inflate a durable prompt. The plan file itself carries the full list. */
const MAX_PROMPTED_TASK_IDS = 24;

function conciseText(value: string, maximumLength = 140): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maximumLength) return normalized;
  return `${normalized.slice(0, maximumLength).trimEnd()}...`;
}

export function buildPlanImplementationPrompt({
  plan,
  confirmedPlanBody,
  confirmedPlanRevisionId,
}: PlanImplementationRequest): string {
  const title = conciseText(plan.title) || "Untitled plan";
  const brief = conciseText(planSummaryLine(confirmedPlanBody) || title).replace(/[.!?]+$/, "");
  const planDirectory = planImplementationDirectory(plan.slug, confirmedPlanRevisionId);
  const planPath = planImplementationPath(plan.slug, confirmedPlanRevisionId);
  const currentTaskPath = planCurrentTaskPath(plan.slug);
  const taskIds = planTaskIds(confirmedPlanBody);
  return [
    `Plan title: ${title}`,
    `Brief: The user requested an end-to-end implementation for ${brief}.`,
    `Confirmed revision: ${confirmedPlanRevisionId}`,
    `Plan directory: ${planDirectory}`,
    `Plan file: ${planPath}`,
    "End-to-end trajectory:",
    "1. Read the plan file before changing code. It defines the scope, constraints, steps, and verification.",
    "2. Inspect affected code, then implement every applicable item with the smallest coherent design.",
    "3. Run the plan's verification and relevant project checks, then report the outcome here.",
    "Do not edit the snapshot. The editable draft is elsewhere.",
    // Without this the interface cannot honestly say what you are working on, so
    // it says nothing. Kept terse on purpose: this prompt is durable and is
    // replayed with the conversation.
    [
      `Before each task, replace ${currentTaskPath} with:`,
      "",
      `  <!-- exec:task=${taskIds[0] ?? "T1"} -->`,
      "  Status: working",
      "",
      taskIds.length > 0
        ? `Ids: ${taskIds.slice(0, MAX_PROMPTED_TASK_IDS).join(", ")}${taskIds.length > MAX_PROMPTED_TASK_IDS ? ", ..." : ""}.`
        : "Use a task id from the plan's checklist.",
      "Status is `working` or `blocked`; when blocked add one short `Note:` line.",
      "Not committed. Finishing a task is unchanged: record it in the progress task files.",
    ].join("\n"),
  ].join("\n\n");
}
