import type { RunView, WorkerLiveness, WorkerView } from './contracts.js';

/** Durable role assigned by the control plane, not the configured role name. */
export type OrchestrationTreeRole = 'orchestrator' | 'worker';
export type OrchestrationContextShape = 'parent' | 'sub-orchestrator' | 'leaf';
export type OrchestrationStatusTone = 'muted' | 'primary' | 'success' | 'warning' | 'danger';

export interface OrchestrationTreeNode {
  worker: WorkerView;
  parentWorkerId: string | null;
  role: OrchestrationTreeRole;
  headline: string | null;
  depth: number;
  children: OrchestrationTreeNode[];
}

export interface OrchestrationRunTree {
  root: OrchestrationTreeNode;
  nodesByWorkerId: ReadonlyMap<string, OrchestrationTreeNode>;
}

export interface OrchestrationTreeContext {
  run: RunView;
  node: OrchestrationTreeNode;
  parent: OrchestrationTreeNode | null;
  children: readonly OrchestrationTreeNode[];
  shape: OrchestrationContextShape;
}

/**
 * Projects a durable orchestration tree without guessing ancestry from tabs,
 * titles, or the order of a snapshot. Older daemon snapshots deliberately
 * return null until the Phase 1 durable parent and role fields are available.
 */
export function orchestrationRunTree(run: RunView): OrchestrationRunTree | null {
  const nodesByWorkerId = new Map<string, OrchestrationTreeNode>();
  for (const worker of run.workers) {
    const durable = durableTreeFields(worker);
    if (!durable || nodesByWorkerId.has(worker.id)) return null;
    nodesByWorkerId.set(worker.id, {
      worker,
      parentWorkerId: durable.parentWorkerId,
      role: durable.role,
      headline: durable.headline,
      depth: 0,
      children: [],
    });
  }

  const roots = [...nodesByWorkerId.values()].filter((node) => node.parentWorkerId === null);
  if (roots.length !== 1 || roots[0]?.role !== 'orchestrator') return null;
  const root = roots[0];

  for (const node of nodesByWorkerId.values()) {
    if (node.parentWorkerId === null) continue;
    const parent = nodesByWorkerId.get(node.parentWorkerId);
    if (!parent || parent === node) return null;
    parent.children.push(node);
  }

  const visited = new Set<string>();
  const assignDepth = (node: OrchestrationTreeNode, depth: number): boolean => {
    if (depth > 3 || visited.has(node.worker.id)) return false;
    if (node.role === 'worker' && node.children.length > 0) return false;
    visited.add(node.worker.id);
    node.depth = depth;
    return node.children.every((child) => assignDepth(child, depth + 1));
  };
  if (!assignDepth(root, 0) || visited.size !== nodesByWorkerId.size) return null;

  return { root, nodesByWorkerId };
}

/**
 * Finds the active node and gives the presentation layer its exact shape.
 * A root with no descendants has no orchestration chrome yet, while a child
 * still receives an up-context even before it has admitted a child itself.
 */
export function orchestrationTreeContext(
  run: RunView,
  conversationOrWorkerId: string | null,
): OrchestrationTreeContext | null {
  const tree = orchestrationRunTree(run);
  if (!tree) return null;
  let node: OrchestrationTreeNode | null = null;
  if (conversationOrWorkerId) {
    if (conversationOrWorkerId === run.parentConversationId || conversationOrWorkerId === tree.root.worker.id) {
      node = tree.root;
    } else {
      node = [...tree.nodesByWorkerId.values()].find(
        (candidate) => candidate.worker.id === conversationOrWorkerId || candidate.worker.conversationId === conversationOrWorkerId,
      ) ?? null;
    }
  }
  if (!node) {
    node = tree.root;
  }
  const parent = node.parentWorkerId === null ? null : tree.nodesByWorkerId.get(node.parentWorkerId) ?? null;
  if (node.role === 'orchestrator' && node.children.length > 0) {
    return { run, node, parent, children: node.children, shape: parent ? 'sub-orchestrator' : 'parent' };
  }
  if (!parent) return null;
  return { run, node, parent, children: node.children, shape: 'leaf' };
}

/** Direct children only. A recursive total would make deep trees misleading. */
export function directChildrenSummary(children: readonly OrchestrationTreeNode[]): string {
  const count = children.length;
  const parts = [`${count} ${count === 1 ? 'area' : 'areas'}`];
  for (const child of children.slice(0, 2)) {
    parts.push(`${child.worker.title} ${treeLivenessLabel(child.worker.liveness)}`);
  }
  return parts.join(' · ');
}

/** The bar and badge use the worst state below their current direct node. */
export function rollupLiveness(node: OrchestrationTreeNode): WorkerLiveness {
  const states = [node.worker.liveness, ...node.children.flatMap((child) => collectLiveness(child))];
  return states.reduce((worst, state) => livenessRank(state) > livenessRank(worst) ? state : worst, 'ready');
}

export function treeLivenessLabel(liveness: WorkerLiveness): string {
  switch (liveness) {
    case 'needs_parent': return 'needs you';
    case 'starting': return 'starting';
    case 'working': return 'working';
    case 'waiting_for_children': return 'waiting for workers';
    case 'quiet': return 'quiet';
    case 'ready': return 'ready';
    case 'queued': return 'queued';
    case 'stopping': return 'stopping';
    case 'stopped':
    case 'failed': return 'stopped';
  }
}

export function statusTone(liveness: WorkerLiveness): OrchestrationStatusTone {
  if (liveness === 'needs_parent') return 'warning';
  if (liveness === 'stopping') return 'warning';
  if (liveness === 'failed' || liveness === 'stopped') return 'danger';
  if (liveness === 'ready') return 'success';
  if (liveness === 'working' || liveness === 'waiting_for_children' || liveness === 'quiet' || liveness === 'starting') return 'primary';
  return 'muted';
}

interface DurableTreeFields {
  parentWorkerId: string | null;
  role: OrchestrationTreeRole;
  headline: string | null;
}

function durableTreeFields(worker: WorkerView): DurableTreeFields | null {
  const value: unknown = worker;
  if (!isRecord(value)) return null;
  const parentWorkerId = value.parentWorkerId;
  const role = value.role;
  const headline = value.headline;
  if (parentWorkerId !== null && typeof parentWorkerId !== 'string') return null;
  if (role !== 'orchestrator' && role !== 'worker') return null;
  if (headline !== null && typeof headline !== 'string') return null;
  return { parentWorkerId, role, headline };
}

function collectLiveness(node: OrchestrationTreeNode): WorkerLiveness[] {
  return [node.worker.liveness, ...node.children.flatMap((child) => collectLiveness(child))];
}

function livenessRank(liveness: WorkerLiveness): number {
  switch (liveness) {
    case 'stopping': return 7;
    case 'needs_parent': return 6;
    case 'failed': return 5;
    case 'stopped': return 4;
    case 'working':
    case 'waiting_for_children':
    case 'quiet': return 3;
    case 'starting': return 2;
    case 'ready': return 1;
    case 'queued': return 0;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
