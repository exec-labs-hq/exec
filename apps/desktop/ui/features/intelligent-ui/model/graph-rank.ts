import type { RawEdge } from './graph-read.js';

const SWEEPS = 2;

export interface DirectedEdge extends RawEdge {
  reversed: boolean;
}

/** One place in a rank: a real node, or the spot a long edge passes through. */
export interface Slot {
  id: string;
  node: boolean;
}

export interface RankedGraph {
  edges: DirectedEdge[];
  rankCount: number;
  ranks: Slot[][];
  routes: string[][];
}

/** Flips the edges that close a cycle, so what is left is acyclic and every node can be ranked. */
function acyclic(ids: readonly string[], edges: readonly RawEdge[]): DirectedEdge[] {
  const out = new Map<string, number[]>();
  edges.forEach((edge, index) => out.set(edge.from, [...(out.get(edge.from) ?? []), index]));
  const state = new Map<string, 'open' | 'done'>();
  const back = new Set<number>();
  const visit = (id: string): void => {
    state.set(id, 'open');
    for (const index of out.get(id) ?? []) {
      const next = edges[index]!.to;
      if (state.get(next) === 'open') back.add(index);
      else if (!state.has(next)) visit(next);
    }
    state.set(id, 'done');
  };
  for (const id of ids) if (!state.has(id)) visit(id);
  return edges.map((edge, index) => (back.has(index) ? { from: edge.to, to: edge.from, label: edge.label, reversed: true } : { ...edge, reversed: false }));
}

export function rankAndOrderGraph(ids: readonly string[], rawEdges: readonly RawEdge[]): RankedGraph {
  const edges = acyclic(ids, rawEdges);
  const rank = new Map<string, number>(ids.map((id) => [id, 0]));
  for (let pass = 0; pass < ids.length; pass += 1) {
    let changed = false;
    for (const edge of edges) {
      const next = rank.get(edge.from)! + 1;
      if (next > rank.get(edge.to)!) { rank.set(edge.to, next); changed = true; }
    }
    if (!changed) break;
  }
  const rankCount = Math.max(...rank.values()) + 1;

  const ranks: Slot[][] = Array.from({ length: rankCount }, () => []);
  ids.forEach((id) => ranks[rank.get(id)!]!.push({ id, node: true }));
  const routes = edges.map((edge, index) => {
    const slots: string[] = [];
    for (let r = rank.get(edge.from)! + 1; r < rank.get(edge.to)!; r += 1) {
      const id = `\u0000${index}:${r}`;
      ranks[r]!.push({ id, node: false });
      slots.push(id);
    }
    return [edge.from, ...slots, edge.to];
  });

  // Neighbours in the adjacent ranks, taken from the routes so a slot is ordered like the edge it carries.
  const above = new Map<string, string[]>();
  const below = new Map<string, string[]>();
  for (const route of routes) {
    route.slice(1).forEach((id, i) => above.set(id, [...(above.get(id) ?? []), route[i]!]));
    route.slice(0, -1).forEach((id, i) => below.set(id, [...(below.get(id) ?? []), route[i + 1]!]));
  }
  const position = new Map<string, number>();
  const reindex = (): void => ranks.forEach((slots) => slots.forEach((slot, i) => position.set(slot.id, i)));
  reindex();
  const sweep = (r: number, neighbours: Map<string, string[]>): void => {
    const score = (slot: Slot): number => {
      const near = neighbours.get(slot.id) ?? [];
      return near.length === 0 ? position.get(slot.id)! : near.reduce((sum, id) => sum + position.get(id)!, 0) / near.length;
    };
    ranks[r] = ranks[r]!.map((slot) => ({ slot, at: score(slot) })).sort((a, b) => a.at - b.at).map((entry) => entry.slot);
    reindex();
  };
  for (let pass = 0; pass < SWEEPS; pass += 1) {
    for (let r = 1; r < rankCount; r += 1) sweep(r, above);
    for (let r = rankCount - 2; r >= 0; r -= 1) sweep(r, below);
  }
  return { edges, rankCount, ranks, routes };
}
