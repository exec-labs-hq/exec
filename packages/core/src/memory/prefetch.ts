/**
 * Safe voice-time prefetch helpers (feature spec T10 / technical PRD "Stable
 * Partial Detector" + "Prefetch Validation").
 *
 * Prefetch is candidate-only: `shouldPrefetch` gates when a stable STT partial
 * is worth speculatively searching memory for, and `validatePrefetch` gates
 * whether a candidate hit is allowed to actually enter the prompt once the
 * final transcript is known. Nothing here injects context by itself — callers
 * (`ContextBuilder`) only use hits that pass `validatePrefetch`.
 */

import type { MemoryScope, MemorySearchHit } from './types.js';

const MIN_PARTIAL_CHARS = 24;
const MIN_PARTIAL_WORDS = 4;
const MAX_UNCHANGED_RATIO = 0.85;

/** Debounce/stability gate: only prefetch on partials that are long enough,
 * have moved on from the prior partial, and changed enough to be worth a new
 * speculative search (technical PRD `shouldPrefetch`). */
export function shouldPrefetch(prev: string, next: string): boolean {
  const text = next.trim();
  if (text.length < MIN_PARTIAL_CHARS) return false;
  if (wordCount(text) < MIN_PARTIAL_WORDS) return false;
  if (text === prev.trim()) return false;
  if (similarityRatio(prev.trim(), text) > MAX_UNCHANGED_RATIO) return false;
  return true;
}

const PREFETCH_MIN_SIMILARITY = 0.15;

/**
 * Conservative post-hoc gate: a prefetched candidate may only enter the
 * prompt once the FINAL transcript is known, and only if it passes every
 * check below. Any failure rejects the candidate — better to fall back to
 * `memory.search` at inference time than bias the model with a wrong guess.
 */
export function validatePrefetch(
  hit: MemorySearchHit,
  finalText: string,
  scope: MemoryScope,
): boolean {
  if (!scopeMatches(hit.scope, scope)) return false;
  const lexical = lexicalEvidence(hit.text, finalText);
  const entity = entityOverlap(hit.entities, finalText);
  if (!lexical && !entity) return false;
  if (finalSimilarity(hit, finalText) < PREFETCH_MIN_SIMILARITY) return false;
  return true;
}

export function scopeMatches(hitScope: MemoryScope, wantScope: MemoryScope): boolean {
  if (hitScope.userId !== wantScope.userId) return false;
  if (wantScope.workspaceId && hitScope.workspaceId !== wantScope.workspaceId) return false;
  if (wantScope.sessionId && hitScope.kind === 'session' && hitScope.sessionId !== wantScope.sessionId) {
    return false;
  }
  return true;
}

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2);
}

export function lexicalEvidence(memoryText: string, finalText: string): boolean {
  const memTokens = new Set(tokens(memoryText));
  const finalTokens = tokens(finalText);
  if (memTokens.size === 0 || finalTokens.length === 0) return false;
  let overlap = 0;
  for (const t of finalTokens) if (memTokens.has(t)) overlap++;
  return overlap >= 1;
}

export function entityOverlap(entities: string[], finalText: string): boolean {
  if (entities.length === 0) return false;
  const lower = finalText.toLowerCase();
  return entities.some((e) => e.length > 1 && lower.includes(e.toLowerCase()));
}

/** Jaccard-style token overlap ratio in [0,1] — a cheap, dependency-free stand
 * in for real semantic similarity until an embedding model is chosen. */
export function finalSimilarity(hit: MemorySearchHit, finalText: string): number {
  const a = new Set(tokens(hit.text));
  const b = new Set(tokens(finalText));
  if (a.size === 0 || b.size === 0) return 0;
  let overlap = 0;
  for (const t of b) if (a.has(t)) overlap++;
  const union = new Set([...a, ...b]).size;
  return union === 0 ? 0 : overlap / union;
}

function wordCount(s: string): number {
  return s.trim().split(/\s+/).filter(Boolean).length;
}

/** Same token-overlap-ratio idea, used to decide whether a new partial has
 * "moved on enough" from the last one to warrant another prefetch call. */
function similarityRatio(a: string, b: string): number {
  if (!a || !b) return 0;
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let overlap = 0;
  for (const t of tb) if (ta.has(t)) overlap++;
  const union = new Set([...ta, ...tb]).size;
  return union === 0 ? 0 : overlap / union;
}
