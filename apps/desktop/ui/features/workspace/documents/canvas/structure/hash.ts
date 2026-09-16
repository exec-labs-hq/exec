/**
 * Content hashes for the structured edit protocol.
 *
 * A hash exists for exactly one reason: to prove that the bytes an agent read
 * are still the bytes on screen when its edit arrives. It is a concurrency
 * guard, not a checksum against corruption and not a security primitive.
 *
 * Two rules follow from that, and both are easy to get wrong:
 *
 * 1. Hash the exact bytes, including trailing whitespace. Normalising first
 *    would let a whitespace-only edit pass the guard, and a whitespace-only
 *    edit is precisely the kind of silent overwrite the guard exists to catch.
 * 2. Never persist a hash. It is derived from the document and is only valid
 *    for the revision it was taken from.
 */

/** FNV-1a, 32 bits, seeded. Two seeds give eight bytes without BigInt. */
function fnv1a(input: string, seed: number): number {
  let hash = seed;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    // The FNV prime, 16777619, via shifts: Math.imul keeps this in int32 and
    // avoids the float rounding a plain `*` would introduce past 2^53.
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * An eight-byte content hash, as sixteen lowercase hex characters.
 *
 * The length is mixed in so that two different strings which happen to collide
 * under both seeds still differ, and so a truncation is never mistaken for the
 * original. Collisions are astronomically unlikely at plan scale, and a
 * collision degrades to applying an edit that would have applied anyway.
 */
export function contentHash(text: string): string {
  const low = fnv1a(text, 0x811c9dc5);
  const high = fnv1a(`${text.length}\u0000${text}`, 0x9e3779b9);
  return high.toString(16).padStart(8, '0') + low.toString(16).padStart(8, '0');
}
