import { rankAndOrderGraph } from './graph-rank.js';
import { MAX_GRAPH_EDGES, MAX_GRAPH_NODES, readEdges, readNodes, wrapLabel } from './graph-read.js';
import type { UiValue } from './types.js';

export { MAX_GRAPH_EDGES, MAX_GRAPH_NODES, wrapLabel };

const CHAR_WIDTH = 6.6;
const LABEL_CHAR_WIDTH = 6;
const LINE_HEIGHT = 15;
const PAD_X = 12;
const PAD_Y = 9;
const MIN_WIDTH = 64;
/** Room between ranks for the arrow, and for the widest edge label to sit between two nodes. */
const MIN_RANK_GAP = 64;
const LABEL_ROOM = 24;
const SLOT_GAP = 18;
const MARGIN = 4;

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

/**
 * Places a graph the model described, so the model never has to pick a coordinate.
 * Everything is a pure function of the input, so the same graph always lands in the same place.
 */
export function layoutGraph(nodesValue: UiValue | undefined, edgesValue: UiValue | undefined, direction: 'row' | 'column'): GraphLayout | null {
  const nodes = readNodes(nodesValue);
  if (nodes.length === 0) return null;
  const ids = nodes.map((node) => node.id);
  const { edges, rankCount, ranks, routes } = rankAndOrderGraph(ids, readEdges(edgesValue, new Set(ids)));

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
