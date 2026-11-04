import type { PersonalResource, WorkerView } from '../../orchestration/public.js';
import type { PersonalResult } from './personal-types.js';

const KINDS = new Set(['file', 'document', 'artifact', 'canvas', 'browser']);
const MAX_RESULTS = 8;
const MAX_MISSING = 5;

/** Defensive: a descriptor is an id to look up natively, so anything malformed is dropped. */
export function validResource(value: unknown): PersonalResource | null {
  const r = value as Partial<PersonalResource> | null;
  if (!r || typeof r.resourceId !== 'string' || r.resourceId === '' || typeof r.title !== 'string'
    || typeof r.version !== 'string' || !KINDS.has(String(r.kind)) || (r.state !== 'saved' && r.state !== 'draft')) return null;
  return r as PersonalResource;
}

/** Results this worker's current receipt declares. Partial work of stopped or failed workers is kept. */
export function workerResults(worker: WorkerView, taken: Set<string>): PersonalResult[] {
  const receipt = worker.personalReceipt;
  if (!receipt || receipt.generation !== worker.generation) return [];
  const results: PersonalResult[] = [];
  for (const raw of (receipt.resources ?? []).slice(0, MAX_RESULTS)) {
    const resource = validResource(raw);
    if (!resource || taken.has(resource.resourceId)) continue;
    taken.add(resource.resourceId);
    results.push({ kind: 'result', id: `${worker.id}:${resource.resourceId}`, workerId: canonicalId(worker.id),
      generation: receipt.generation, reportRevision: receipt.reportRevision, resource });
  }
  return results;
}

/** Declared results that did not resolve, as bounded display names. */
export function missingResults(worker: WorkerView): string[] {
  const receipt = worker.personalReceipt;
  if (!receipt || receipt.generation !== worker.generation) return [];
  return (receipt.missingArtifacts ?? []).slice(0, MAX_MISSING)
    .map((name) => String(name).replace(/\s+/gu, ' ').trim().slice(0, 80)).filter(Boolean);
}

/** The Task inventory is rendered once, outside any worker, deduplicated by resource id. */
export function inventoryResults(inventory: readonly PersonalResource[] | undefined, taken: Set<string>): PersonalResult[] {
  const results: PersonalResult[] = [];
  for (const raw of inventory ?? []) {
    const resource = validResource(raw);
    if (!resource || taken.has(resource.resourceId)) continue;
    taken.add(resource.resourceId);
    results.push({ kind: 'result', id: `task:${resource.resourceId}`, workerId: null, generation: null,
      reportRevision: null, resource });
  }
  return results;
}

export const canonicalId = (id: string): string => id.replace(/^queued_/u, '');
