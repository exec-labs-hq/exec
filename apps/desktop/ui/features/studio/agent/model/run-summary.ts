import type { CanvasAgentResult } from './contracts.js';

export type RunSummary = CanvasAgentResult['summary'];
export type RunOutcome = 'completed' | 'failed' | 'stopped';

const HASH = /^[0-9a-f]{40}(\.(png|jpe?g|webp|gif))?$/;
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;

/**
 * Validate an authoritative run.end reply (contracts 4.4). Counts are nonnegative safe integers and
 * every image is a lowercase SHA-1 with an optional media extension. The image list keeps its authoritative length.
 */
export function parseRunSummary(reply: unknown): RunSummary | null {
  const summary = record(record(reply)?.summary);
  if (!summary) return null;
  const { created, updated, deleted, images } = summary;
  if (!count(created) || !count(updated) || !count(deleted) || !Array.isArray(images)) return null;
  const hashes: string[] = [];
  for (const hash of images) {
    if (typeof hash !== 'string' || !HASH.test(hash)) return null;
    hashes.push(hash);
  }
  return { created, updated, deleted, images: hashes };
}

export const isChanged = (summary: RunSummary): boolean =>
  summary.created + summary.updated + summary.deleted > 0 || summary.images.length > 0;

/** A confirmed completed turn with nothing changed is "unchanged". */
export function resultStatus(outcome: RunOutcome, summary: RunSummary): CanvasAgentResult['status'] {
  if (outcome === 'completed') return isChanged(summary) ? 'completed' : 'unchanged';
  return outcome;
}
