import type { FlowchartModel } from 'pele';
import type { Vector } from '@exec-studio/scene-graph';

/**
 * Reads a Pele flowchart as native shapes and bound connectors, or returns null when Canvas cannot show it
 * the way Pele drew it. The caller then imports Pele's own drawing as editable artwork instead.
 */
export const DIAGRAM_LIMIT = 120;
const LABEL_LIMIT = 1000;
/** How far, in diagram units, a native straight connector may stray from Pele's route. */
const ROUTE_TOLERANCE = 8;
const DEFAULT_RADIUS = 6;

export interface DiagramNode extends Vector {
  id: string;
  label: string;
  width: number;
  height: number;
  radius: number;
  shape: 'RECTANGLE' | 'ELLIPSE' | 'POLYGON';
}
export interface DiagramEdge {
  start: string;
  end: string;
  label: string;
  arrow: boolean;
  dashed: boolean;
}

/** The only Pele shapes whose outline is a rectangle, an ellipse or a diamond. */
const SHAPES = new Map<string, DiagramNode['shape']>([
  ['pele-shape-rect', 'RECTANGLE'], ['pele-shape-rounded', 'RECTANGLE'],
  ['pele-shape-circle', 'ELLIPSE'], ['pele-shape-diam', 'POLYGON'],
]);
/** Straight edges with an open or pointed end, drawn solid or dotted. Pele draws everything else differently. */
const EDGE_ENDS = new Set(['arrow_point', 'arrow_open']);
const EDGE_STROKES = new Set(['normal', 'dotted']);
const NUMBER = '-?\\d+(?:\\.\\d+)?';
const POLYLINE = new RegExp(`^M${NUMBER},${NUMBER}(?:L${NUMBER},${NUMBER})+$`);

/** Canvas text is plain, so markup, entities and markdown would show up literally. */
function plainLabel(text: string, type: string): boolean {
  return type !== 'markdown' && text.length <= LABEL_LIMIT && !/[<>&]/.test(text);
}

function readNode(element: Element, label: string): Omit<DiagramNode, 'id'> | null {
  const shape = [...element.classList].map(name => SHAPES.get(name)).find(Boolean);
  const translation = /^translate\((-?[\d.]+)[, ]+(-?[\d.]+)\)$/.exec(element.getAttribute('transform') ?? '');
  if (!shape || !translation) return null;
  const rectangle = element.querySelector('rect');
  const ellipse = element.querySelector('circle');
  const points = element.querySelector('polygon')?.getAttribute('points')?.trim().split(/[\s,]+/).map(Number) ?? [];
  const xs = points.filter((_, index) => index % 2 === 0);
  const ys = points.filter((_, index) => index % 2 === 1);
  const [width, height] = shape === 'ELLIPSE'
    ? [2 * Number(ellipse?.getAttribute('r')), 2 * Number(ellipse?.getAttribute('r'))]
    : shape === 'POLYGON'
      ? [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]
      : [Number(rectangle?.getAttribute('width')), Number(rectangle?.getAttribute('height'))];
  const radius = Number(rectangle?.getAttribute('rx')) || DEFAULT_RADIUS;
  const [x, y] = [Number(translation[1]), Number(translation[2])];
  if (![x, y, width, height].every(Number.isFinite) || width < 1 || height < 1) return null;
  return { x, y, width, height, radius, label, shape };
}

function distanceToLine(point: Vector, first: Vector, last: Vector): number {
  const length = Math.hypot(last.x - first.x, last.y - first.y);
  return Math.abs((last.x - first.x) * (first.y - point.y) - (first.x - point.x) * (last.y - first.y)) / length;
}

/** The ends of Pele's route for an edge when it drew one straight line, else null. */
function straightRoute(route: Element | undefined): [Vector, Vector] | null {
  const d = route?.querySelector('path')?.getAttribute('d') ?? '';
  if (!POLYLINE.test(d)) return null;
  const points = Array.from(d.matchAll(new RegExp(`(${NUMBER}),(${NUMBER})`, 'g')), ([, x, y]) => ({ x: Number(x), y: Number(y) }));
  const [first, last] = [points.at(0), points.at(-1)];
  if (!first || !last || (first.x === last.x && first.y === last.y)) return null;
  return points.every(point => distanceToLine(point, first, last) <= ROUTE_TOLERANCE) ? [first, last] : null;
}

/** True when a straight connector between the two shapes' centres would follow Pele's route. */
function connectorFollows(route: [Vector, Vector], start: Vector, end: Vector): boolean {
  return [start, end].every(centre => distanceToLine(centre, route[0], route[1]) <= ROUTE_TOLERANCE);
}

export function readFlowchart(model: FlowchartModel, svg: Document, width: number, height: number) {
  if (!model.nodes.size || model.nodes.size > DIAGRAM_LIMIT || model.subgraphs.length) return null;
  const nodes = new Map<string, DiagramNode>();
  for (const element of svg.querySelectorAll('.pele-node[data-id]')) {
    const id = element.getAttribute('data-id') ?? '';
    const source = model.nodes.get(id);
    const label = source?.text ?? id;
    const node = source && plainLabel(label, source.labelType) ? readNode(element, label) : null;
    if (node) nodes.set(id, { ...node, id });
  }
  if (nodes.size !== model.nodes.size) return null;
  const routes = new Map(Array.from(svg.querySelectorAll('.pele-edge[data-id]'), element => [element.getAttribute('data-id'), element]));
  const pairs = new Set<string>();
  const edges: DiagramEdge[] = [];
  for (const edge of model.edges) {
    const [start, end] = [nodes.get(edge.start), nodes.get(edge.end)];
    const pair = [edge.start, edge.end].sort().join('\0');
    // Two edges between one pair of shapes would draw on top of each other as straight connectors.
    if (!start || !end || start === end || pairs.has(pair) || !plainLabel(edge.text, edge.labelType)
      || !EDGE_ENDS.has(edge.type ?? '') || !EDGE_STROKES.has(edge.stroke ?? '')) return null;
    const route = edge.id ? straightRoute(routes.get(edge.id)) : null;
    if (!route || !connectorFollows(route, start, end)) return null;
    pairs.add(pair);
    edges.push({ start: edge.start, end: edge.end, label: edge.text, arrow: edge.type !== 'arrow_open', dashed: edge.stroke === 'dotted' });
  }
  return { kind: 'flowchart' as const, nodes: [...nodes.values()], edges, width, height };
}
