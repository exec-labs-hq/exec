import type { ProjectDoc } from "@exec-studio/sync";
import type { GenerationOverlayItem } from "@exec-studio/core/canvas";

const MAX_ITEMS = 128;
const LABEL_MAX = 80;
const FAILED_LABEL = "Generation failed";

function placeholdersOf(record: { get(key: string): unknown }): string[] {
  const placement = record.get("placement") as { placeholders?: unknown } | undefined;
  const ids = placement?.placeholders;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

function clip(text: string): string {
  return text.length <= LABEL_MAX ? text : `${text.slice(0, LABEL_MAX - 1)}…`;
}

/**
 * Placeholder items (design 8.4) for every request in the replica. Pending and running requests
 * keep the sweep, a failed one shows its message, and a finished one fades only when its
 * completion was observed here (`finishedAt`). Cancelled requests and malformed records draw
 * nothing. Reads only; never writes the document.
 */
export function generationItems(
  project: ProjectDoc,
  finishedAt: ReadonlyMap<string, number>,
  startedAt: (generationId: string) => number,
): GenerationOverlayItem[] {
  const items: GenerationOverlayItem[] = [];
  // A failed request that a later request retried gives its placeholders to that request.
  const retried = new Set<string>();
  for (const record of project.generations.values()) {
    const source = record.get("retryOf");
    if (typeof source === "string") retried.add(source);
  }
  for (const [id, record] of project.generations) {
    const kind = record.get("kind");
    if (kind !== undefined && kind !== "image") continue;
    const state = record.get("state");
    if (state === "failed" && retried.has(id)) continue;
    const total = Number(record.get("total"));
    if (!Number.isInteger(total) || total < 1 || total > 4) continue;
    if (state === "done" && !finishedAt.has(id)) continue;
    if (state !== "pending" && state !== "running" && state !== "done" && state !== "failed") continue;
    const source = record.get("prompt");
    const prompt = typeof source === "string" ? source : "";
    const done = Number(record.get("done"));
    const partial = state === "failed" && record.get("partial") === true
      && Number.isInteger(done) && done > 0 && done < total;
    const label = partial ? `${done} of ${total} images generated`
      : state === "failed" ? FAILED_LABEL : clip(prompt);
    placeholdersOf(record).slice(0, total).forEach((nodeId, index) => {
      if (partial && index < done) return;
      if (items.length >= MAX_ITEMS) return;
      items.push({
        nodeId,
        state,
        label,
        caption: total > 1 ? `${index + 1} of ${total}` : state === "running" ? "Generating" : "Queued",
        index: index + 1,
        total,
        since: state === "done" ? finishedAt.get(id)! : startedAt(id),
      });
    });
  }
  return items;
}
