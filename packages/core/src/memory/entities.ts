/**
 * Cheap, dependency-free named-entity heuristic (feature spec T9 "Add layered
 * extraction pipeline"). `execm`'s extraction pass clusters fact notes into
 * episodes and refreshes standing context by shared `entities` \u2014 it needs
 * real signal on the TS side that produces the trace writes in the first
 * place. A real NER/entity-linking model is future work; this exists so the
 * pipeline has something honest to work with today (`Kernel`'s post-turn
 * trace writes are tagged with this).
 */

// Common capitalized sentence-starters/pronouns we don't want mistaken for
// named entities. False negatives here are fine (we just miss an entity);
// false positives just add noise to `entities`, so this list stays small and
// conservative rather than exhaustive.
const ENTITY_STOPWORDS = new Set([
  'the', 'this', 'that', 'these', 'those', 'i', 'you', 'we', 'exec', 'user',
  'what', 'when', 'where', 'why', 'how', 'can', 'could', 'would', 'should',
  'do', 'does', 'did', 'is', 'are', 'was', 'were',
]);

/** Extract up to `max` capitalized-word entity candidates from `text`,
 * de-duplicated case-insensitively and skipping common stopwords. */
export function extractEntities(text: string, max = 5): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /\b([A-Z][a-zA-Z]{2,})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && out.length < max) {
    const word = m[1];
    const lower = word.toLowerCase();
    if (ENTITY_STOPWORDS.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    out.push(word);
  }
  return out;
}
