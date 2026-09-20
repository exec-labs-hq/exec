/** Final Plan editor document mutation classification.
 * Deciding whether an agent only added, or also rewrote.
 *
 * This is the guard that lets agent output land straight in the document. It is
 * deliberately conservative: anything that is not provably additive is a
 * rewrite, and a rewrite goes to a proposal a person has to accept. An agent
 * cannot talk its way onto the direct-write path by claiming it only appended -
 * the claim is never read, only the bytes are.
 */

export type AppendClassification =
  | { kind: 'append'; at: number; text: string }
  | { kind: 'insert'; at: number; text: string }
  | { kind: 'unchanged' }
  | { kind: 'rewrite' };

/**
 * The largest plan body the native writer will persist.
 *
 * This must track `MAX_BODY_BYTES` in `src-tauri/src/exec/mod.rs`, which counts
 * UTF-8 bytes, not JavaScript characters. Accepting content the writer would
 * refuse is not a cosmetic mismatch: it leaves the person unable to save their
 * own next keystroke.
 */
export const MAX_PLAN_BODY_BYTES = 65_536;

const utf8 = new TextEncoder();

/** True when `body` is too large for the plan writer to accept. */
export function exceedsPlanBodyLimit(body: string): boolean {
  // Fast path: one UTF-16 unit is at most three UTF-8 bytes, so a short string
  // cannot possibly exceed the limit and does not need encoding.
  if (body.length * 3 <= MAX_PLAN_BODY_BYTES) return false;
  return utf8.encode(body).length > MAX_PLAN_BODY_BYTES;
}

/**
 * Compare the document as it was before a turn against what the agent wrote.
 *
 * `append` means every original byte survives and the new text is a pure
 * suffix. `insert` means every original byte survives contiguously with new
 * text spliced at one point. Everything else - including a trailing-whitespace
 * normalisation - is a rewrite.
 */
export function classifyAgentEdit(baseline: string, next: string): AppendClassification {
  if (next === baseline) return { kind: 'unchanged' };
  if (next.length < baseline.length) return { kind: 'rewrite' };

  if (next.startsWith(baseline)) {
    return { kind: 'append', at: baseline.length, text: next.slice(baseline.length) };
  }

  // An insertion splits the baseline at exactly one point: a shared prefix and a
  // shared suffix that together account for every original byte.
  let prefix = 0;
  while (prefix < baseline.length && baseline[prefix] === next[prefix]) prefix += 1;

  let suffix = 0;
  const maxSuffix = baseline.length - prefix;
  while (
    suffix < maxSuffix &&
    baseline[baseline.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  if (prefix + suffix !== baseline.length) return { kind: 'rewrite' };
  return { kind: 'insert', at: prefix, text: next.slice(prefix, next.length - suffix) };
}

/** First markdown heading in a block of text, used to name what an agent added. */
export function firstHeading(text: string): string | null {
  for (const line of text.split('\n')) {
    const heading = line.match(/^#{1,6}\s+(.+?)\s*$/)?.[1];
    if (heading) return heading.slice(0, 120);
  }
  return null;
}
