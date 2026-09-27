/** Aggregate, privacy-safe availability for one agent tool family. */
export interface AgentToolCapacity {
  active: number;
  limit: number;
}

/**
 * Reject malformed host payloads before they can make the Console advertise a
 * misleading capacity state. The Rust command remains the authority for these
 * values; this only protects the untrusted renderer boundary.
 */
export function parseAgentToolCapacity(value: unknown): AgentToolCapacity {
  if (
    typeof value !== 'object'
    || value === null
    || !Number.isSafeInteger((value as { active?: unknown }).active)
    || !Number.isSafeInteger((value as { limit?: unknown }).limit)
  ) {
    throw new TypeError('invalid agent tool capacity');
  }

  const { active, limit } = value as { active: number; limit: number };
  if (active < 0 || limit < 1 || active > limit) {
    throw new RangeError('invalid agent tool capacity bounds');
  }
  return { active, limit };
}
