/** Final Plan editor document identity helpers.
 * Pure helpers for turning a Home outcome into a plan's portable identity and
 * for parsing a plan.md into the checklist the engine tracks. No IO here.
 */
import type { PublishDocumentInput, PublishSubPlanInput } from '../../model/projector.js';
import type { SubPlanKind } from '../../model/contracts.js';
export {
  deriveTitle,
  normalizeRemote,
  slugify,
  UNTITLED_PLAN_TITLE,
} from '../../model/identity.js';
export { planKey, planKeys } from '../../board/model/plan-keys.js';

/** A parsed checklist item from a plan.md. */
export interface ParsedTask {
  execTaskId: string;
  title: string;
  kind: SubPlanKind;
  position: number;
}

const TASK_LINE = /^\s*[-*]\s*\[( |x|X)\]\s*(.*?)\s*<!--\s*exec:task=([A-Za-z0-9._-]+)\s*-->/;

/**
 * Parse a plan.md into checklist items. Kind is decided by the section heading
 * the item sits under: a "Verification" heading yields verification items (which
 * require evidence), everything else yields implementation items.
 */
export function parseTasks(markdown: string): ParsedTask[] {
  const tasks: ParsedTask[] = [];
  let kind: SubPlanKind = "implementation";
  let position = 0;
  const seen = new Set<string>();
  for (const line of markdown.split("\n")) {
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      kind = /verif/i.test(heading[1] ?? "") ? "verification" : "implementation";
      continue;
    }
    const match = line.match(TASK_LINE);
    if (!match) continue;
    const title = (match[2] ?? "").trim();
    const execTaskId = match[3] ?? "";
    if (!title || !execTaskId || seen.has(execTaskId)) continue; // ignore duplicate/blank ids
    seen.add(execTaskId);
    tasks.push({ execTaskId, title, kind, position: position++ });
  }
  return tasks;
}

/** Build the immutable document set + checklist for a confirm from a plan.md. */
export function buildSnapshot(markdown: string): {
  documents: PublishDocumentInput[];
  subPlans: PublishSubPlanInput[];
} {
  const tasks = parseTasks(markdown);
  const documents: PublishDocumentInput[] = [
    { logicalPath: "plan.md", kind: "plan", body: markdown },
  ];
  const subPlans: PublishSubPlanInput[] = [];
  for (const task of tasks) {
    const nn = String(task.position + 1).padStart(2, "0");
    const safeId = task.execTaskId.replace(/[^A-Za-z0-9._-]/g, "-");
    documents.push({
      logicalPath: `tasks/${nn}-${safeId}.md`,
      kind: "task",
      execTaskId: task.execTaskId,
      body: `- [ ] ${task.title} <!-- exec:task=${task.execTaskId} -->\n`,
    });
    subPlans.push({
      execTaskId: task.execTaskId,
      title: task.title,
      position: task.position,
      kind: task.kind,
    });
  }
  return { documents, subPlans };
}

/** A calm starter plan.md seeded from the outcome the user typed. */
export function planTemplate(title: string, prompt: string): string {
  const summary = prompt.trim() || "Describe the outcome and constraints here.";
  return [
    `# ${title}`,
    "",
    "## Summary",
    "",
    summary,
    "",
    "## Implementation",
    "",
    "- [ ] First implementation step <!-- exec:task=t1 -->",
    "",
    "## Verification",
    "",
    "- [ ] Builds and tests pass <!-- exec:task=v1 -->",
    "",
  ].join("\n");
}
