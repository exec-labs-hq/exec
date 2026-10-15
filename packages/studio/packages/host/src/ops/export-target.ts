import type { ExportTarget } from "@exec-studio/core/io";
import type { ProjectSession } from "../session";
import { HostError } from "../errors";

/** Contracts 1.3: one export names 1..1,000 distinct nodes. */
const MAX_EXPORT_NODES = 1000;

/**
 * The one admission check for every selection export (code, .fig): exactly one of `nodeId` or
 * `nodeIds`, each an existing layer on the same canvas page. Returning the adapter target here
 * keeps each exporter from re-deriving scope, so no exporter can accept what another refuses.
 */
export function resolveExportTarget(
  session: ProjectSession,
  args: { nodeId?: string; nodeIds?: string[] },
): ExportTarget {
  if (Boolean(args.nodeId) === Boolean(args.nodeIds))
    throw new HostError(
      "invalid_arguments",
      "Choose one canvas export target.",
    );
  const ids = args.nodeIds ?? [args.nodeId!];
  if (
    !ids.length ||
    ids.length > MAX_EXPORT_NODES ||
    new Set(ids).size !== ids.length
  )
    throw new HostError(
      "invalid_arguments",
      "Canvas export selection is invalid.",
    );
  const graph = session.editor.graph;
  const pages = new Set<string>();
  for (const id of ids) {
    if (!graph.getNode(id))
      throw new HostError("not_found", "Canvas node does not exist.");
    const page = graph.closest(id, (node) => node.type === "CANVAS");
    if (!page || !session.project.pages.toArray().includes(page.id))
      throw new HostError(
        "invalid_arguments",
        "Canvas export target is invalid.",
      );
    pages.add(page.id);
  }
  if (pages.size !== 1)
    throw new HostError(
      "invalid_arguments",
      "Choose nodes on one canvas page.",
    );
  return args.nodeId
    ? { scope: "node", nodeId: args.nodeId }
    : { scope: "selection", nodeIds: ids };
}
