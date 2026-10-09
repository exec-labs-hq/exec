import type { MemoryCandidateRecord } from './types.js';

type WithLevel = Pick<MemoryCandidateRecord, 'confidence_level'>;

/**
 * A suggestion from a smooth session: no correction from the person and little
 * trial and error. The memory service decides the band; the screen never
 * compares scores itself.
 */
export function isLowConfidence(candidate: WithLevel): boolean {
  return candidate.confidence_level === 'low';
}

/**
 * Sort key for the review queue: high first, then medium.
 */
export function confidenceRank(candidate: WithLevel): number {
  return candidate.confidence_level === 'medium' ? 1 : 0;
}
