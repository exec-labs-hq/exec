import { MAX_GLB_NODE_DEPTH } from './types.js';

export type GraphCheck = { ok: true; meshRefs: number[] } | { ok: false; code: string; message: string };

/**
 * Validates the node hierarchy without recursion: every node has at most one parent, the
 * hierarchy is acyclic, and depth stays within MAX_GLB_NODE_DEPTH. Returns per-mesh reference counts.
 */
export function checkNodeGraph(nodes: readonly Record<string, unknown>[], meshCount: number): GraphCheck {
  const n = nodes.length;
  const children: number[][] = [];
  const inDegree = new Uint8Array(n);
  const meshRefs = new Array<number>(meshCount).fill(0);
  for (const node of nodes) {
    if (node.mesh !== undefined) {
      if (typeof node.mesh !== 'number' || !Number.isInteger(node.mesh) || node.mesh < 0 || node.mesh >= meshCount) {
        return { ok: false, code: 'glb_node_mesh', message: 'Node mesh index out of range.' };
      }
      meshRefs[node.mesh] = (meshRefs[node.mesh] ?? 0) + 1;
    }
    const list = node.children;
    if (list !== undefined && (!Array.isArray(list) || !list.every((c) => typeof c === 'number' && Number.isInteger(c) && c >= 0 && c < n))) {
      return { ok: false, code: 'glb_node_children', message: 'Node children index out of range.' };
    }
    children.push((list as number[] | undefined) ?? []);
  }
  for (const list of children) {
    for (const c of list) {
      if (inDegree[c] === 1) return { ok: false, code: 'glb_node_multi_parent', message: 'GLB nodes may have at most one parent.' };
      inDegree[c] = 1;
    }
  }
  const stack: Array<[number, number]> = [];
  let visited = 0;
  for (let root = 0; root < n; root += 1) {
    if (inDegree[root] === 1) continue;
    stack.push([root, 1]);
    while (stack.length > 0) {
      const [idx, depth] = stack.pop()!;
      visited += 1;
      if (depth > MAX_GLB_NODE_DEPTH) return { ok: false, code: 'glb_node_depth', message: `GLB node hierarchy exceeds max depth ${MAX_GLB_NODE_DEPTH}.` };
      for (const c of children[idx] ?? []) stack.push([c, depth + 1]);
    }
  }
  if (visited !== n) return { ok: false, code: 'glb_node_cycle', message: 'Cycle detected in GLB node hierarchy.' };
  return { ok: true, meshRefs };
}
