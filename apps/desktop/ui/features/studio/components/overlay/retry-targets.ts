import type { ProjectDoc } from "@exec-studio/sync";
import { retryAvailability } from "./retry-availability.js";

const MAX_TARGETS = 32;
export interface RetryTarget {
  generationId: string;
  /** The placeholders of the failed request; the button anchors on the first. */
  nodeIds: readonly string[];
}

/** Failed requests that may offer Try again (a recorded request, not yet retried). Reads only. */
export function retryTargets(project: ProjectDoc): RetryTarget[] {
  const targets: RetryTarget[] = [];
  for (const [id, record] of project.generations) {
    if (targets.length >= MAX_TARGETS) break;
    const kind = record.get("kind");
    if (kind !== undefined && kind !== "image") continue;
    if (retryAvailability(record, project.generations.values()).kind !== "ready") continue;
    const ids = (record.get("placement") as { placeholders?: unknown } | undefined)?.placeholders;
    const nodeIds = Array.isArray(ids) ? ids.filter((value): value is string => typeof value === "string") : [];
    if (nodeIds.length > 0) targets.push({ generationId: id, nodeIds });
  }
  return targets;
}
