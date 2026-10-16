import type { ProjectSession } from "../session";

/** A selection is a handful of layers; the cap keeps one reply small even if a person selects everything. */
const MAX_NODES = 50;

/**
 * What the person has selected, read-only. Selections are only ever reported by a window (`selection.report`);
 * the hidden client an agent opens never reports one, so it adds nothing. Several windows are merged in client
 * order without duplicates, and an id that no longer exists is skipped, so a stale report can never name a
 * deleted layer.
 */
export function readSelection(session: ProjectSession): {
  count: number;
  truncated?: true;
  nodes: { id: string; name: string; type: string }[];
} {
  const nodes: { id: string; name: string; type: string }[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const client of session.clients.values()) {
    for (const id of client.selection) {
      const node = session.project.nodes.get(id);
      if (!node || seen.has(id)) continue;
      seen.add(id);
      total += 1;
      if (nodes.length < MAX_NODES)
        nodes.push({ id, name: String(node.get("name")), type: String(node.get("type")) });
    }
  }
  return { count: total, ...(total > nodes.length ? { truncated: true as const } : {}), nodes };
}
