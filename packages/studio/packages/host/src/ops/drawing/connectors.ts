import { refreshSketchConnectorPages, type ConnectorPages } from "@exec-studio/core/sketch";
import { createOrigin, type ProjectDoc } from "@exec-studio/sync";
import type { SceneGraph } from "@exec-studio/scene-graph";
import { changedNodeIds } from "../../admission";
import type { ProjectSession } from "../../session";

type Changes = ReadonlyMap<string, ReadonlySet<string>>;

/** Old membership catches moves/deletions; current membership catches creations/reparenting. */
export function connectorPages(session: ProjectSession, candidate: ProjectDoc, ids: readonly string[]): Changes {
  const affected = new Map<string, Set<string>>();
  for (const id of ids) {
    const before = session.project.nodes.get(id)?.get("page");
    const after = candidate.nodes.get(id)?.get("page");
    for (const page of [before, after]) {
      if (typeof page !== "string") continue;
      let changed = affected.get(page);
      if (!changed) affected.set(page, changed = new Set());
      changed.add(id);
    }
  }
  return affected;
}

/** Pages whose arrows can be refreshed: real pages without an unresolved merge conflict. */
function refreshable(session: ProjectSession, graph: SceneGraph, pages: Iterable<string>, changes?: Changes): ConnectorPages {
  const result = new Map<string, ReadonlySet<string> | undefined>();
  for (const page of pages) {
    if (graph.getNode(page)?.type === "CANVAS" && !session.mergeConflicts.some(item => item.pageId === page))
      result.set(page, changes?.get(page));
  }
  return result;
}

export function refreshCandidateConnectors(session: ProjectSession, candidate: ProjectDoc, graph: SceneGraph) {
  const changes = connectorPages(session, candidate, changedNodeIds(session.project, candidate));
  refreshSketchConnectorPages(graph, refreshable(session, graph, changes.keys(), changes));
}

export function refreshSessionConnectors(session: ProjectSession, pages?: readonly string[] | Changes) {
  if (session.readOnly) return;
  const changes = pages && !Array.isArray(pages) ? pages as Changes : undefined;
  const targets = changes ? changes.keys() : (pages as readonly string[] | undefined) ?? session.project.pages.toArray();
  const graph = session.editor.graph;
  session.binding.transact(createOrigin({ actor: "system:drawing", label: "Connect shapes" }), () =>
    refreshSketchConnectorPages(graph, refreshable(session, graph, targets, changes)));
}
