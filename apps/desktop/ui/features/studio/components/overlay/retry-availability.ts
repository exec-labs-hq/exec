/** The read-only shape of a replica generation record (a Yjs map satisfies it). */
export interface GenerationRecordLike {
  get(key: string): unknown;
}
export type RetryAvailability =
  | { kind: 'ready' }
  | { kind: 'unavailable'; reason: 'not_failed' | 'no_request' | 'already_retried' | 'partial' };

/**
 * Display hint only (contracts 13.9): the host stays authoritative and answers `conflict`.
 * A record is retryable when it failed, carries the request recorded since S11, and no replica
 * record names it as `retryOf`. Older records have no request and never get Try again.
 * Partial batches keep paid outputs; a whole-batch retry would replace those outputs.
 */
export function retryAvailability(
  record: GenerationRecordLike,
  generations: Iterable<GenerationRecordLike>,
): RetryAvailability {
  if (record.get('state') !== 'failed') return { kind: 'unavailable', reason: 'not_failed' };
  if (record.get('partial') === true) return { kind: 'unavailable', reason: 'partial' };
  const request = record.get('request');
  if (typeof request !== 'object' || request === null) return { kind: 'unavailable', reason: 'no_request' };
  const id = record.get('id');
  for (const other of generations)
    if (typeof id === 'string' && other.get('retryOf') === id) return { kind: 'unavailable', reason: 'already_retried' };
  return { kind: 'ready' };
}
