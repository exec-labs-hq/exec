import type { UiValue } from './types.js';
import { asRecord, display, isList, readProperty } from './values.js';

/**
 * Places a graph the model described, so the model never has to pick a coordinate. Nodes are ranked by
 * the longest path from a source, ordered inside each rank by their neighbours, and an edge that skips
 * ranks is routed through a reserved slot in each rank it crosses, so it never runs through a node.
 * Everything is a pure function of the input, so the same graph always lands in the same place.
 */

export const MAX_GRAPH_NODES = 24;
export const MAX_GRAPH_EDGES = 48;
const MAX_LABEL_LINE = 18;
const MAX_LABEL_LINES = 3;
const CHAR_WIDTH = 6.6;
const LABEL_CHAR_WIDTH = 6;
const MAX_EDGE_LABEL = 24;
const LINE_HEIGHT = 15;
const PAD_X = 12;
const PAD_Y = 9;
const MIN_WIDTH = 64;
/** Room between ranks for the arrow, and for the widest edge label to sit between two nodes. */
const MIN_RANK_GAP = 64;
const LABEL_ROOM = 24;
const SLOT_GAP = 18;
const MARGIN = 4;
const SWEEPS = 2;

export interface GraphNode {
  id: string;
  lines: string[];
  tone: string;
  x: number;
  y: number;
}

export interface GraphEdge {
  key: string;
  from: string;
  to: string;
  /** Path through the node borders and any slots in between, always drawn from the lower rank to the higher. */
  d: string;
  label: string;
  labelX: number;
  labelY: number;
  /** The arrow points at the start of the path, because the edge runs against the ranks. */
  reversed: boolean;
}

export interface GraphLayout {
  width: number;
  height: number;
  nodeWidth: number;
  nodeHeight: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

interface RawEdge {
  from: string;
  to: string;
  label: string;
}

/** Shortens `line` to fit a label line, ending in dots when something was cut. */
const ellipsize = (line: string): string => (line.length > MAX_LABEL_LINE ? `${line.slice(0, MAX_LABEL_LINE - 3)}...` : line);

/** Word-wraps a label to at most a few short lines, cutting a word that is too long on its own. */
export function wrapLabel(label: string): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of label.split(/\s+/).filter(Boolean)) {
    const piece = ellipsize(word);
    if (current && current.length + 1 + piece.length > MAX_LABEL_LINE) {
      lines.push(current);
      current = piece;
    } else current = current ? `${current} ${piece}` : piece;
  }
  if (current) lines.push(current);
  const kept = lines.slice(0, MAX_LABEL_LINES);
  if (lines.length > MAX_LABEL_LINES) kept[MAX_LABEL_LINES - 1] = ellipsize(`${kept[MAX_LABEL_LINES - 1]}...`);
  return kept.length > 0 ? kept : [''];
}

function readNodes(value: UiValue | undefined): Array<{ id: string; label: string; tone: string }> {
  const seen = new Set<string>();
  const nodes: Array<{ id: string; label: string; tone: string }> = [];
  for (const entry of isList(value) ? value : []) {
    const record = asRecord(entry);
    const id = display(record ? readProperty(record, 'id') : entry).trim();
    if (!id || seen.has(id) || nodes.length >= MAX_GRAPH_NODES) continue;
    seen.add(id);
    const label = record ? display(readProperty(record, 'label')).trim() : '';
    nodes.push({ id, label: label || id, tone: record ? display(readProperty(record, 'tone')) : '' });
  }
  return nodes;
}

function readEdges(value: UiValue | undefined, known: ReadonlySet<string>): RawEdge[] {
  const seen = new Set<string>();
  const edges: RawEdge[] = [];
  for (const entry of isList(value) ? value : []) {
    const record = asRecord(entry);
    const pair = isList(entry) ? entry : null;
    const from = display(record ? readProperty(record, 'from') : pair?.[0]).trim();
    const to = display(record ? readProperty(record, 'to') : pair?.[1]).trim();
    const key = `${from}\n${to}`;
    if (!known.has(from) || !known.has(to) || from === to || seen.has(key) || edges.length >= MAX_GRAPH_EDGES) continue;
    seen.add(key);
    const label = display(record ? readProperty(record, 'label') : pair?.[2]).trim();
    edges.push({ from, to, label: label.length > MAX_EDGE_LABEL ? `${label.slice(0, MAX_EDGE_LABEL - 3)}...` : label });
  }
  return edges;
}

/** Flips the edges that close a cycle, so what is left is acyclic and every node can be ranked. */
function acyclic(ids: readonly string[], edges: readonly RawEdge[]): Array<RawEdge & { reversed: boolean }> {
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

/** One place in a rank: a real node, or the spot a long edge passes through. */
interface Slot {
  id: string;
  node: boolean;
}

export function layoutGraph(nodesValue: UiValue | undefined, edgesValue: UiValue | undefined, direction: 'row' | 'column'): GraphLayout | null {
  const nodes = readNodes(nodesValue);
  if (nodes.length === 0) return null;
  const ids = nodes.map((node) => node.id);
  const edges = acyclic(ids, readEdges(edgesValue, new Set(ids)));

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

  const lines = new Map(nodes.map((node) => [node.id, wrapLabel(node.label)]));
  const widest = Math.max(...[...lines.values()].flat().map((line) => line.length));
  const tallest = Math.max(...[...lines.values()].map((entry) => entry.length));
  const nodeWidth = Math.max(MIN_WIDTH, Math.ceil(widest * CHAR_WIDTH) + PAD_X * 2);
  const nodeHeight = tallest * LINE_HEIGHT + PAD_Y * 2;
  const along = direction === 'row' ? nodeWidth : nodeHeight;
  const across = direction === 'row' ? nodeHeight : nodeWidth;
  const longestEdgeLabel = Math.max(0, ...edges.map((edge) => edge.label.length));
  // A label sits flat between two nodes, so only a row layout needs the gap to fit its width.
  const rankGap = direction === 'row' ? Math.max(MIN_RANK_GAP, Math.ceil(longestEdgeLabel * LABEL_CHAR_WIDTH) + LABEL_ROOM) : MIN_RANK_GAP;
  const widestRank = Math.max(...ranks.map((slots) => slots.length));
  const extent = widestRank * across + (widestRank - 1) * SLOT_GAP;

  const centre = new Map<string, { u: number; v: number }>();
  ranks.forEach((slots, r) => {
    const used = slots.length * across + (slots.length - 1) * SLOT_GAP;
    slots.forEach((slot, i) => centre.set(slot.id, {
      u: MARGIN + r * (along + rankGap) + along / 2,
      v: MARGIN + (extent - used) / 2 + i * (across + SLOT_GAP) + across / 2,
    }));
  });
  const point = (id: string, edge: 'out' | 'in' | 'mid', offset = 0): { x: number; y: number } => {
    const { u, v } = centre.get(id)!;
    const shift = edge === 'out' ? along / 2 : edge === 'in' ? -along / 2 : 0;
    return direction === 'row' ? { x: u + shift, y: v + offset } : { x: v + offset, y: u + shift };
  };

  const pairCounts = new Map<string, number>();
  for (const edge of edges) {
    const key = `${edge.from}\n${edge.to}`;
    pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
  }

  const drafted = edges.map((edge, i) => {
    const route = routes[i]!;
    const paired = route.length === 2 && (pairCounts.get(`${edge.from}\n${edge.to}`) ?? 0) > 1;
    const offset = paired ? (edge.reversed ? 8 : -8) : 0;
    const points = route.map((id, step) => point(id, step === 0 ? 'out' : step === route.length - 1 ? 'in' : 'mid', offset));
    let middle: { x: number; y: number };
    if (route.length > 2 && direction === 'column') {
      middle = { x: (points[0]!.x + points[1]!.x) / 2, y: points[0]!.y + rankGap / 2 };
    } else if (route.length > 2) {
      middle = points[Math.floor(points.length / 2)]!;
    } else {
      middle = {
        x: (points[0]!.x + points[1]!.x) / 2,
        y: (points[0]!.y + points[1]!.y) / 2 + (paired && direction === 'column' ? (edge.reversed ? 9 : -9) : 0),
      };
    }
    return {
      key: `${i}`,
      from: edge.reversed ? edge.to : edge.from,
      to: edge.reversed ? edge.from : edge.to,
      points,
      label: edge.label,
      labelX: middle.x,
      labelY: middle.y,
      reversed: edge.reversed,
    };
  });

  const majors = rankCount * along + (rankCount - 1) * rankGap + MARGIN * 2;
  const minors = extent + MARGIN * 2;
  const baseWidth = direction === 'row' ? majors : minors;
  const baseHeight = direction === 'row' ? minors : majors;
  let padLeft = 0;
  let padRight = 0;
  for (const edge of drafted) {
    if (!edge.label) continue;
    const half = Math.ceil((edge.label.length * LABEL_CHAR_WIDTH) / 2) + MARGIN;
    padLeft = Math.max(padLeft, half - edge.labelX);
    padRight = Math.max(padRight, edge.labelX + half - baseWidth);
  }

  const graphEdges = drafted.map((edge): GraphEdge => {
    const pts = padLeft > 0 ? edge.points.map((p) => ({ x: p.x + padLeft, y: p.y })) : edge.points;
    let d = `M${pts[0]!.x} ${pts[0]!.y}`;
    for (let step = 1; step < pts.length; step += 1) {
      const a = pts[step - 1]!;
      const b = pts[step]!;
      const bend = (direction === 'row' ? b.x - a.x : b.y - a.y) / 2;
      const c1 = direction === 'row' ? `${a.x + bend} ${a.y}` : `${a.x} ${a.y + bend}`;
      const c2 = direction === 'row' ? `${b.x - bend} ${b.y}` : `${b.x} ${b.y - bend}`;
      d += ` C${c1} ${c2} ${b.x} ${b.y}`;
    }
    return { key: edge.key, from: edge.from, to: edge.to, d, label: edge.label, labelX: edge.labelX + padLeft, labelY: edge.labelY, reversed: edge.reversed };
  });

  const placed = nodes.map((node): GraphNode => {
    const { u, v } = centre.get(node.id)!;
    return {
      id: node.id, lines: lines.get(node.id)!, tone: node.tone,
      x: (direction === 'row' ? u : v) - nodeWidth / 2 + padLeft,
      y: (direction === 'row' ? v : u) - nodeHeight / 2,
    };
  });
  return {
    width: baseWidth + padLeft + padRight,
    height: baseHeight,
    nodeWidth, nodeHeight, nodes: placed, edges: graphEdges,
  };
}
