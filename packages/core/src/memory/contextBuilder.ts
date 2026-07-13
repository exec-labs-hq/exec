/**
 * ContextBuilder — progressive-disclosure memory context (feature spec T3
 * "Design bounded context builder" / technical PRD "Progressive Disclosure").
 *
 * Reads only the tiny, always-available standing context plus any prefetch
 * candidates that survive final-transcript validation, formats them into one
 * bounded text block, and hands that block to the kernel to append to the
 * system prompt. It never touches `ContextManager.messages`/`window()` — raw
 * conversation history stays exactly as `Kernel` already builds it; this is
 * an ADDITIVE, small, capped block, not a replacement for existing
 * compaction (`ContextManager.compact()` still owns bounding the raw tail).
 */

import type { MemoryClient } from './MemoryClient.js';
import { validatePrefetch } from './prefetch.js';
import type { MemoryScope, MemorySearchHit } from './types.js';

/** Hard char budget for the whole memory block appended to the system prompt
 * (feature spec "max hot-context block" bound). */
const MAX_CONTEXT_BLOCK_CHARS = 1600;
const MAX_SNIPPET_CHARS = 240;

export class ContextBuilder {
  constructor(private readonly memory: MemoryClient) {}

  /**
   * Returns a bounded, human-readable memory block to append to the system
   * prompt, or '' when memory has nothing (or is unavailable). Every memory
   * call here is best-effort: a slow/broken engine degrades to an empty
   * block, never to a stalled/broken turn.
   */
  async build(userText: string, scope: MemoryScope, epoch: number): Promise<string> {
    const [standing, prefetched] = await Promise.all([
      this.memory.standingContext(scope).catch(() => [] as MemorySearchHit[]),
      this.memory
        .consumePrefetch({ finalText: userText, epoch, scope })
        .catch(() => [] as MemorySearchHit[]),
    ]);
    const validated = prefetched.filter((hit) => validatePrefetch(hit, userText, scope));
    const combined = dedupe([...standing, ...validated]);
    if (combined.length === 0) return '';
    return formatMemoryBlock(combined);
  }
}

function dedupe(hits: MemorySearchHit[]): MemorySearchHit[] {
  const seen = new Set<string>();
  const out: MemorySearchHit[] = [];
  for (const h of hits) {
    if (seen.has(h.id)) continue;
    seen.add(h.id);
    out.push(h);
  }
  return out;
}

function formatMemoryBlock(hits: MemorySearchHit[]): string {
  const lines: string[] = ['Relevant local memory (call memory.search/memory.open for more):'];
  let budget = MAX_CONTEXT_BLOCK_CHARS - lines[0].length;
  for (const hit of hits) {
    const snippet = clip(hit.summary || hit.text, MAX_SNIPPET_CHARS);
    const line = `- [${hit.kind}] ${snippet}`;
    if (line.length > budget) break;
    lines.push(line);
    budget -= line.length;
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

function clip(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}
