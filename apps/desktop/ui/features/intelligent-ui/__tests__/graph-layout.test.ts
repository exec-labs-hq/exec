import { describe, expect, test } from 'vitest';

import { layoutGraph, MAX_GRAPH_EDGES, MAX_GRAPH_NODES, wrapLabel, type GraphLayout } from '../model/graph-layout.js';
import type { UiValue } from '../model/types.js';

const layout = (nodes: UiValue, edges: UiValue = [], direction: 'row' | 'column' = 'row') => {
  const result = layoutGraph(nodes, edges, direction);
  if (!result) throw new Error('no layout');
  return result;
};
const at = (result: ReturnType<typeof layout>, id: string) => result.nodes.find((node) => node.id === id)!;

function assertInvariants(result: GraphLayout): void {
  expect(Number.isFinite(result.width) && result.width > 0).toBe(true);
  expect(Number.isFinite(result.height) && result.height > 0).toBe(true);
  for (const node of result.nodes) {
    expect(node.x).toBeGreaterThanOrEqual(0);
    expect(node.y).toBeGreaterThanOrEqual(0);
    expect(node.x + result.nodeWidth).toBeLessThanOrEqual(result.width + 1e-6);
    expect(node.y + result.nodeHeight).toBeLessThanOrEqual(result.height + 1e-6);
  }
  for (let i = 0; i < result.nodes.length; i += 1) {
    for (let j = i + 1; j < result.nodes.length; j += 1) {
      const a = result.nodes[i]!;
      const b = result.nodes[j]!;
      const apart = a.x + result.nodeWidth <= b.x || b.x + result.nodeWidth <= a.x
        || a.y + result.nodeHeight <= b.y || b.y + result.nodeHeight <= a.y;
      expect(apart, `nodes ${a.id} and ${b.id} overlap`).toBe(true);
    }
  }
  for (const edge of result.edges) {
    const coords = [...edge.d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
    expect(coords.length).toBeGreaterThanOrEqual(8);
    expect(coords.every(Number.isFinite)).toBe(true);
    if (edge.label) {
      const halfW = (edge.label.length * 6) / 2;
      const halfH = 6;
      expect(edge.labelX - halfW).toBeGreaterThanOrEqual(0);
      expect(edge.labelX + halfW).toBeLessThanOrEqual(result.width + 1e-6);
      expect(edge.labelY - halfH).toBeGreaterThanOrEqual(0);
      expect(edge.labelY + halfH).toBeLessThanOrEqual(result.height + 1e-6);
      for (const node of result.nodes) {
        const clear = edge.labelX + halfW <= node.x || node.x + result.nodeWidth <= edge.labelX - halfW
          || edge.labelY + halfH <= node.y || node.y + result.nodeHeight <= edge.labelY - halfH;
        expect(clear, `label "${edge.label}" overlaps node ${node.id}`).toBe(true);
      }
    }
  }
  for (let i = 0; i < result.edges.length; i += 1) {
    for (let j = i + 1; j < result.edges.length; j += 1) {
      const a = result.edges[i]!;
      const b = result.edges[j]!;
      expect(a.d, `edges ${i} and ${j} share identical path`).not.toBe(b.d);
      if (a.label && b.label) {
        const apart = Math.abs(a.labelX - b.labelX) >= 12 || Math.abs(a.labelY - b.labelY) >= 12;
        expect(apart, `labels "${a.label}" and "${b.label}" collide`).toBe(true);
      }
    }
  }
}

describe('layoutGraph', () => {
  test('places a chain left to right, one rank per step', () => {
    const result = layout(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]);
    expect(at(result, 'a').x).toBeLessThan(at(result, 'b').x);
    expect(at(result, 'b').x).toBeLessThan(at(result, 'c').x);
    expect(at(result, 'a').y).toBe(at(result, 'b').y);
  });

  test('places a chain top to bottom in column mode', () => {
    const result = layout(['a', 'b'], [['a', 'b']], 'column');
    expect(at(result, 'a').y).toBeLessThan(at(result, 'b').y);
    expect(at(result, 'a').x).toBe(at(result, 'b').x);
  });

  test('no two nodes overlap, however the graph branches', () => {
    const result = layout(
      ['root', 'a', 'b', 'c', 'd', 'e'],
      [['root', 'a'], ['root', 'b'], ['root', 'c'], ['a', 'd'], ['b', 'd'], ['c', 'e'], ['root', 'e']],
    );
    for (const first of result.nodes) {
      for (const second of result.nodes) {
        if (first === second) continue;
        const apart = first.x + result.nodeWidth <= second.x || second.x + result.nodeWidth <= first.x
          || first.y + result.nodeHeight <= second.y || second.y + result.nodeHeight <= first.y;
        expect(apart, `${first.id} vs ${second.id}`).toBe(true);
      }
    }
  });

  test('every node and edge lies inside the drawing', () => {
    const result = layout(['a', 'b', 'c'], [['a', 'b'], ['a', 'c'], ['b', 'c']]);
    for (const node of result.nodes) {
      expect(node.x).toBeGreaterThanOrEqual(0);
      expect(node.y).toBeGreaterThanOrEqual(0);
      expect(node.x + result.nodeWidth).toBeLessThanOrEqual(result.width);
      expect(node.y + result.nodeHeight).toBeLessThanOrEqual(result.height);
    }
  });

  test('an edge that skips a rank is routed through a slot of its own, clear of the node in between', () => {
    const result = layout(['a', 'b', 'c'], [['a', 'b'], ['b', 'c'], ['a', 'c']]);
    const long = result.edges[2]!;
    const bend = long.d.match(/C/g) ?? [];
    expect(bend.length).toBe(2);
    expect(result.edges[0]!.d.match(/C/g)).toHaveLength(1);
    // The through point sits in b's rank but not on b.
    const through = long.d.split(' C')[1]!.split(' ').slice(-2).map(Number);
    const b = at(result, 'b');
    const inside = through[0]! > b.x && through[0]! < b.x + result.nodeWidth && through[1]! > b.y && through[1]! < b.y + result.nodeHeight;
    expect(inside).toBe(false);
  });

  test('a cycle is drawn: the edge that closes it points back and the rest keep their order', () => {
    const result = layout(['a', 'b', 'c'], [['a', 'b'], ['b', 'c'], ['c', 'a']]);
    expect(result.edges.map((edge) => edge.reversed)).toEqual([false, false, true]);
    expect(at(result, 'a').x).toBeLessThan(at(result, 'c').x);
  });

  test('is deterministic: the same graph always lands in the same place', () => {
    const nodes = ['a', 'b', 'c', 'd'];
    const edges = [['a', 'c'], ['b', 'c'], ['c', 'd'], ['a', 'd']];
    expect(layout(nodes, edges)).toEqual(layout(nodes, edges));
  });

  test('unknown ids, self loops and repeated edges are dropped, and nodes may be bare strings or objects', () => {
    const result = layout(
      ['a', { id: 'b', label: 'Bee', tone: 'success' }, { label: 'no id' }],
      [['a', 'b'], ['a', 'b'], ['b', 'b'], ['a', 'missing'], { from: 'b', to: 'a', label: 'back' }],
    );
    expect(result.nodes.map((node) => node.id)).toEqual(['a', 'b']);
    expect(at(result, 'b')).toMatchObject({ lines: ['Bee'], tone: 'success' });
    expect(result.edges).toHaveLength(2);
    expect(result.edges.find((edge) => edge.label === 'back')?.reversed).toBe(true);
  });

  test('makes room between ranks for the longest edge label, and keeps a long one short', () => {
    const plain = layout(['a', 'b'], [['a', 'b']]);
    const labelled = layout(['a', 'b'], [{ from: 'a', to: 'b', label: 'strongest pull' }]);
    expect(labelled.width).toBeGreaterThan(plain.width);
    const long = layout(['a', 'b'], [{ from: 'a', to: 'b', label: 'x'.repeat(200) }]);
    expect(long.edges[0]!.label).toHaveLength(24);
    expect(long.width).toBeLessThan(plain.width + 200);
  });

  test('is bounded in nodes, and is null with nothing to draw', () => {
    const many = Array.from({ length: MAX_GRAPH_NODES + 10 }, (_, i) => `n${i}`);
    expect(layout(many).nodes).toHaveLength(MAX_GRAPH_NODES);
    expect(layoutGraph([], [], 'row')).toBeNull();
    expect(layoutGraph('nope', undefined, 'row')).toBeNull();
  });

  test('separates opposing 2-cycle edges, preserves [from, to, label] tuples, and keeps column labels inside viewBox and clear of nodes', () => {
    const tupleLayout = layout(
      [{ id: 'n', label: 'Magnetic north' }, { id: 'e', label: 'Earth' }, { id: 's', label: 'Magnetic south' }],
      [['n', 'e', 'field lines'], ['e', 's']],
      'column',
    );
    expect(tupleLayout.edges[0]?.label).toBe('field lines');
    assertInvariants(tupleLayout);

    for (const dir of ['row', 'column'] as const) {
      const twoCycle = layout(
        ['Client', 'Server'],
        [{ from: 'Client', to: 'Server', label: 'request' }, { from: 'Server', to: 'Client', label: 'response' }],
        dir,
      );
      expect(twoCycle.edges).toHaveLength(2);
      assertInvariants(twoCycle);
      assertInvariants(layout(
        ['r0', 'r1', 'r2', 'r3', 'r4'],
        [['r0', 'r1'], ['r1', 'r2'], ['r2', 'r3'], ['r3', 'r4'], { from: 'r0', to: 'r4', label: 'twenty-four char label!!' }],
        dir,
      ));
      const cappedNodes = Array.from({ length: MAX_GRAPH_NODES + 4 }, (_, i) => `node_${i}`);
      const cappedEdges = Array.from({ length: MAX_GRAPH_EDGES + 10 }, (_, i) => ({
        from: `node_${i % MAX_GRAPH_NODES}`,
        to: `node_${(i * 7 + 3) % MAX_GRAPH_NODES}`,
        label: `edge_${i}`,
      }));
      assertInvariants(layout(cappedNodes, cappedEdges, dir));
    }
  });
});

describe('wrapLabel', () => {
  test('wraps on words, keeps short labels whole and cuts what cannot fit', () => {
    expect(wrapLabel('Short')).toEqual(['Short']);
    expect(wrapLabel('a fairly long label here')).toEqual(['a fairly long', 'label here']);
    expect(wrapLabel('x'.repeat(40))[0]).toHaveLength(18);
    const long = wrapLabel('one two three four five six seven eight nine ten eleven twelve');
    expect(long).toHaveLength(3);
    expect(long[2]!.endsWith('...')).toBe(true);
    expect(wrapLabel('   ')).toEqual(['']);
  });
});
