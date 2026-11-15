import type { UiValue } from './types.js';
import { asRecord, display, isList, readProperty } from './values.js';

export const MAX_GRAPH_NODES = 24;
export const MAX_GRAPH_EDGES = 48;
const MAX_LABEL_LINE = 18;
const MAX_LABEL_LINES = 3;
const MAX_EDGE_LABEL = 24;

export interface RawNode {
  id: string;
  label: string;
  tone: string;
}

export interface RawEdge {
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

export function readNodes(value: UiValue | undefined): RawNode[] {
  const seen = new Set<string>();
  const nodes: RawNode[] = [];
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

export function readEdges(value: UiValue | undefined, known: ReadonlySet<string>): RawEdge[] {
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

/** Reports authoring mistakes that `readNodes` and `readEdges` would otherwise drop silently. */
export function diagnoseGraph(nodesValue: UiValue | undefined, edgesValue: UiValue | undefined): { empty: boolean; messages: string[] } {
  const nodes = readNodes(nodesValue);
  if (nodes.length === 0) return { empty: true, messages: ['graph needs at least one node'] };
  const known = new Set(nodes.map((node) => node.id));
  const messages: string[] = [];
  for (const entry of isList(edgesValue) ? edgesValue : []) {
    const record = asRecord(entry);
    const pair = isList(entry) ? entry : null;
    const from = display(record ? readProperty(record, 'from') : pair?.[0]).trim();
    const to = display(record ? readProperty(record, 'to') : pair?.[1]).trim();
    if (!from || !to || !known.has(from) || !known.has(to)) {
      const bad = !from || !known.has(from) ? from || '(empty)' : to || '(empty)';
      messages.push(`graph edge references unknown node ${bad}`);
    } else if (from === to) {
      messages.push(`graph edge on ${from} cannot loop to itself`);
    }
  }
  return { empty: false, messages };
}
