import type { RemotePlan } from "./contracts.js";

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

export function planCurrentTaskPath(slug: string): string {
  return `.exec/plans/${slug}/progress/current-task`;
}

export function planTaskIds(confirmedPlanBody: string): string[] {
  const seen = new Set<string>();
  for (const match of confirmedPlanBody.matchAll(/exec:task=([A-Za-z0-9._-]+)/g)) {
    const id = match[1];
    if (id) seen.add(id);
  }
  return [...seen];
}

export function buildPlanImplementationPrompt(request: PlanImplementationRequest): string {
  const title = conciseText(request.plan.title) || "Untitled plan";
  const brief = conciseText(summaryLine(request.confirmedPlanBody) || title).replace(/[.!?]+$/, "");
  const planDirectory = planImplementationDirectory(request.plan.slug, request.confirmedPlanRevisionId);
  const planPath = planImplementationPath(request.plan.slug, request.confirmedPlanRevisionId);
  const currentTaskPath = planCurrentTaskPath(request.plan.slug);
  const taskIds = planTaskIds(request.confirmedPlanBody);
  return [
    `Plan title: ${title}`,
    `Brief: The user requested an end-to-end implementation for ${brief}.`,
    `Confirmed revision: ${request.confirmedPlanRevisionId}`,
    `Plan directory: ${planDirectory}`,
    `Plan file: ${planPath}`,
    "End-to-end trajectory:",
    "1. Read the plan file before changing code. It defines the scope, constraints, steps, and verification.",
    "2. Inspect affected code, then implement every applicable item with the smallest coherent design.",
    "3. Run the plan's verification and relevant project checks, then report the outcome here.",
    "Do not edit the snapshot. The editable draft is elsewhere.",
    [
      `Before each task, replace ${currentTaskPath} with:`, "",
      `  <!-- exec:task=${taskIds[0] ?? "T1"} -->`, "  Status: working", "",
      taskIds.length > 0
        ? `Ids: ${taskIds.slice(0, 24).join(", ")}${taskIds.length > 24 ? ", ..." : ""}.`
        : "Use a task id from the plan's checklist.",
      "Status is `working` or `blocked`; when blocked add one short `Note:` line.",
      "Not committed. Finishing a task is unchanged: record it in the progress task files.",
    ].join("\n"),
  ].join("\n\n");
}

function conciseText(value: string, maximumLength = 140): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length <= maximumLength ? normalized : `${normalized.slice(0, maximumLength).trimEnd()}...`;
}

function summaryLine(body: string): string {
  const paragraph: string[] = [];
  let inFence = false;
  for (const rawLine of body.trim().split("\n")) {
    const line = rawLine.trim();
    if (/^(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence || !line && paragraph.length === 0) continue;
    if (!line) break;
    if (line.startsWith("#") || line.startsWith("<!--") || /^\s*[-*+]\s*\[[ xX]\]/.test(line)) continue;
    if (/^([-*_]\s*){3,}$/.test(line) || line.startsWith("|")) continue;
    paragraph.push(line);
  }
  const text = paragraph.join(" ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/^>\s*/, "")
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+\.\s+/, "")
    .replace(/\s+/g, " ").trim();
  return text.length > 200 ? `${text.slice(0, 200).trimEnd()}...` : text;
}
