import type { SceneGraph, SceneNode } from "@exec-studio/scene-graph";

/** Pure layout helpers for generation placement (contracts 13.4). Read-only on the graph. */
export const GAP = 24;
export const ROW = 4;
export const LONG_SIDE = 320;
const RING_STEP = 48;
const RINGS = 8;
const MAX_SIBLINGS = 5000;
export interface Size {
  width: number;
  height: number;
}
export interface Rect extends Size {
  x: number;
  y: number;
}
export interface Spot {
  x: number;
  y: number;
}

/** Rows of at most four using each item's actual width, with a 24 pixel gap both ways. */
export function flow(sizes: readonly Size[], x0: number, y0: number): Spot[] {
  const spots: Spot[] = [];
  let y = y0;
  for (let start = 0; start < sizes.length; start += ROW) {
    const row = sizes.slice(start, start + ROW);
    let x = x0;
    for (const size of row) {
      spots.push({ x, y });
      x += size.width + GAP;
    }
    y += Math.max(...row.map((size) => size.height)) + GAP;
  }
  return spots;
}
export function flowExtent(sizes: readonly Size[]): Size {
  let width = 0;
  let height = 0;
  for (let start = 0; start < sizes.length; start += ROW) {
    const row = sizes.slice(start, start + ROW);
    width = Math.max(
      width,
      row.reduce((total, size) => total + size.width, 0) + (row.length - 1) * GAP,
    );
    height += Math.max(...row.map((size) => size.height)) + (start > 0 ? GAP : 0);
  }
  return { width, height };
}

/** 320 long side scaled by the request's aspect ratio (the existing sizing rule). */
export function aspectSize(aspect: string | undefined): Size | undefined {
  const [w, h] = (aspect ?? "1:1").split(":").map(Number);
  const ratio = w / h;
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 20 || ratio < 0.05)
    return undefined;
  return ratio >= 1
    ? { width: LONG_SIDE, height: LONG_SIDE / ratio }
    : { width: LONG_SIDE * ratio, height: LONG_SIDE };
}

/** First four words in Title Case, or the fallback for names with no letters. */
export function groupName(prompt: string): string {
  const words = prompt
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
  return words || "Generated Images";
}

/**
 * Absolute bounds. A GROUP that holds children is measured by the union of those children: the width and
 * height a created GROUP node carries are a default, not its content, so trusting them lets the next
 * generation land on top of a group that is really larger. An empty group keeps its own size.
 */
export function boundsOf(graph: SceneGraph, node: SceneNode, depth = 4): Rect {
  const origin = graph.getAbsolutePosition(node.id);
  const own = { x: origin.x, y: origin.y, width: node.width, height: node.height };
  if (node.type !== "GROUP" || depth === 0) return own;
  const children = graph.getChildren(node.id);
  if (children.length === 0) return own;
  const parts = children.map((child) => boundsOf(graph, child, depth - 1));
  const left = Math.min(...parts.map((part) => part.x));
  const top = Math.min(...parts.map((part) => part.y));
  const right = Math.max(...parts.map((part) => part.x + part.width));
  const bottom = Math.max(...parts.map((part) => part.y + part.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;

/**
 * Deterministic, bounded free-rectangle search on one page. The candidate is tried
 * first, then Chebyshev rings of 48 px up to 8 rings (each ring nearest-first), each against every page sibling
 * inflated by 24 and the viewport's measured chrome. More than 5,000 siblings or
 * no free ring places the block below all scene and chrome bounds.
 */
export function firstFree(
  graph: SceneGraph,
  pageId: string,
  candidate: Spot,
  size: Size,
  fallbackX: number,
  obstacles: readonly Rect[] = [],
): Spot {
  const siblings = graph.getChildren(pageId);
  if (siblings.length > MAX_SIBLINGS) return below(graph, siblings, fallbackX, obstacles);
  const blocked = siblings.map((node) => {
    const rect = boundsOf(graph, node);
    return {
      x: rect.x - GAP,
      y: rect.y - GAP,
      width: rect.width + 2 * GAP,
      height: rect.height + 2 * GAP,
    };
  }).concat(obstacles);
  const free = (spot: Spot) =>
    !blocked.some((rect) => overlaps({ ...spot, ...size }, rect));
  if (free(candidate)) return candidate;
  for (let ring = 1; ring <= RINGS; ring++)
    for (const [dx, dy] of ringSteps(ring)) {
      const spot = { x: candidate.x + dx * RING_STEP, y: candidate.y + dy * RING_STEP };
      if (free(spot)) return spot;
    }
  return below(graph, siblings, fallbackX, obstacles);
}

/**
 * The steps on one Chebyshev ring, nearest to the centre first, then below, then right. Scanning the ring
 * in raster order would take its top-left corner first, which can be as far from the centre as the ring
 * reaches, and throws a new image far from the work it belongs beside.
 */
function ringSteps(ring: number): Array<[number, number]> {
  const steps: Array<[number, number]> = [];
  for (let dy = -ring; dy <= ring; dy++)
    for (let dx = -ring; dx <= ring; dx++)
      if (Math.max(Math.abs(dx), Math.abs(dy)) === ring) steps.push([dx, dy]);
  return steps.sort(
    ([ax, ay], [bx, by]) => ax * ax + ay * ay - (bx * bx + by * by) || by - ay || bx - ax,
  );
}
function below(graph: SceneGraph, siblings: SceneNode[], x: number, obstacles: readonly Rect[]): Spot {
  const bottom = siblings.reduce((max, node) => {
    const rect = boundsOf(graph, node);
    return Math.max(max, rect.y + rect.height);
  }, 0);
  const chromeBottom = obstacles.reduce((max, rect) => Math.max(max, rect.y + rect.height), 0);
  return { x, y: Math.max(bottom, chromeBottom) + GAP };
}
