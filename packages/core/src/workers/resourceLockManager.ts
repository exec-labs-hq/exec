/**
 * ResourceLockManager — in-memory read/write/exclusive worker locks.
 *
 * Parallel workers are only safe when their requested resources are compatible.
 * This module owns that conflict matrix before worker launch. Data flow:
 * WorkerSpec/tool policy -> planned ResourceRequests -> acquire/release lease.
 */

import type { ResourceRequest, WorkerToolPolicy } from './modelRouter.js';

/** A granted set of resource locks for one worker/task owner. */
export interface ResourceLease {
  id: string;
  ownerId: string;
  resources: ResourceRequest[];
  createdAt: number;
}

export interface ResourceConflict {
  requested: ResourceRequest;
  heldBy: ResourceLease;
  heldResource: ResourceRequest;
}

export type AcquireResult =
  | { ok: true; lease: ResourceLease }
  | { ok: false; conflicts: ResourceConflict[] };

export interface ResourceLockManagerOptions {
  now?: () => number;
}

export interface ResourcePlanInput {
  workspaceId: string;
  toolPolicy: WorkerToolPolicy;
  paths?: readonly string[];
  commands?: readonly string[];
  memory?: boolean;
}

/** Simple lock table with conservative compatibility rules. */
export class ResourceLockManager {
  private leases = new Map<string, ResourceLease>();
  private nextId = 1;
  private now: () => number;

  constructor(options: ResourceLockManagerOptions = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  /** Try to lock all resources atomically for one owner. */
  acquire(ownerId: string, resources: readonly ResourceRequest[]): AcquireResult {
    const normalized = resources.map(normalizeResource);
    const conflicts = this.conflictsFor(normalized);
    if (conflicts.length > 0) return { ok: false, conflicts };

    const lease: ResourceLease = {
      id: `lease-${this.nextId++}`,
      ownerId,
      resources: normalized,
      createdAt: this.now(),
    };
    this.leases.set(lease.id, lease);
    return { ok: true, lease };
  }

  /** Release a lease by id. Unknown leases are harmless no-ops. */
  release(leaseId: string): void {
    this.leases.delete(leaseId);
  }

  /** Release every lease held by one worker/task owner. */
  releaseOwner(ownerId: string): void {
    for (const lease of this.snapshot()) {
      if (lease.ownerId === ownerId) this.leases.delete(lease.id);
    }
  }

  /** Current lock table for diagnostics/tests. */
  snapshot(): ResourceLease[] {
    return [...this.leases.values()].map((lease) => ({
      ...lease,
      resources: lease.resources.map((resource) => ({ ...resource })),
    }));
  }

  private conflictsFor(resources: readonly ResourceRequest[]): ResourceConflict[] {
    const conflicts: ResourceConflict[] = [];
    for (const requested of resources) {
      for (const heldBy of this.leases.values()) {
        for (const heldResource of heldBy.resources) {
          if (resourcesConflict(requested, heldResource)) {
            conflicts.push({ requested, heldBy, heldResource });
          }
        }
      }
    }
    return conflicts;
  }
}

/** Plan conservative resource locks for a worker's tool policy. */
export function planWorkerResources(input: ResourcePlanInput): ResourceRequest[] {
  const resources: ResourceRequest[] = [];
  if (input.memory) resources.push({ kind: 'memory', id: 'default', mode: 'read' });

  switch (input.toolPolicy) {
    case 'no_tools':
      return resources;
    case 'read_only':
      resources.push({ kind: 'workspace', id: input.workspaceId, mode: 'read' });
      break;
    case 'verify':
      resources.push({ kind: 'workspace', id: input.workspaceId, mode: 'read' });
      for (const command of input.commands ?? []) {
        resources.push({ kind: 'command', id: command, mode: 'exclusive' });
      }
      break;
    case 'write':
      if (input.paths?.length) {
        for (const path of input.paths) resources.push({ kind: 'path', id: path, mode: 'write' });
      } else {
        resources.push({ kind: 'workspace', id: input.workspaceId, mode: 'write' });
      }
      break;
  }

  return resources.map(normalizeResource);
}

function resourcesConflict(a: ResourceRequest, b: ResourceRequest): boolean {
  if (a.kind !== b.kind) return false;
  if (a.id !== b.id) return false;
  if (a.mode === 'read' && b.mode === 'read') return false;
  return true;
}

function normalizeResource(resource: ResourceRequest): ResourceRequest {
  return {
    kind: resource.kind,
    id: normalizeId(resource.id),
    mode: resource.mode,
  };
}

function normalizeId(id: string): string {
  return id.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '') || '.';
}
