/**
 * SentenceBuffer — turns streaming model text into speakable chunks.
 *
 * TTS wants natural units; latency wants small ones. Without this buffer the
 * first spoken audio waits for the whole answer. Flush rules, in order:
 * - newline: always a boundary.
 * - sentence terminators (. ! ?): flushable from MIN_CHARS (12) — real
 *   sentence ends should leave immediately.
 * - clause boundaries (, ; :): flushable once the pending chunk reaches
 *   `softChars` (default 80) — long clause-y sentences start speaking early
 *   instead of waiting for their final period.
 * - HARD_CHARS (220): force a break (prefer a clause boundary, then a space)
 *   so TTS never waits on unbounded output.
 * Data flow: kernel assistant_text_delta → DualChannelParser (spoken channel)
 * → here → SpeechScheduler ('answer' priority) → TTS.
 */

// sentence ends may flush short ("Done."); clause cuts below softChars sound
// choppy, so they wait until the chunk is worth speaking on its own.
const MIN_CHARS = 12;
const HARD_CHARS = 220;
const DEFAULT_SOFT_CHARS = 80;

const ABBREVIATIONS = new Set([
  'dr',
  'mr',
  'mrs',
  'ms',
  'prof',
  'sr',
  'jr',
  'st',
  'vs',
  'etc',
  'e.g',
  'i.e',
]);

/** Tuning knobs for chunking; only latency-relevant ones are exposed. */
export interface SentenceBufferOptions {
  /** chunk length at which a clause boundary (, ; :) becomes flushable.
   * Lower = earlier first audio but choppier prosody. Default 80. */
  softChars?: number;
}

/**
 * Incrementally turns text deltas into speakable chunks. The buffer favors
 * sentence boundaries, but flushes long clauses (>= softChars) so TTS does not
 * wait forever on very long model output.
 */
export class SentenceBuffer {
  private buf = '';
  private readonly softChars: number;

  constructor(opts: SentenceBufferOptions = {}) {
    this.softChars = opts.softChars ?? DEFAULT_SOFT_CHARS;
  }

  push(delta: string): string[] {
    this.buf += delta;
    return this.drain(false);
  }

  flush(): string[] {
    return this.drain(true);
  }

  reset(): void {
    this.buf = '';
  }

  private drain(force: boolean): string[] {
    const out: string[] = [];
    for (;;) {
      const idx = this.boundaryIndex(force);
      if (idx < 0) break;
      const text = clean(this.buf.slice(0, idx + 1));
      this.buf = this.buf.slice(idx + 1);
      if (text) out.push(text);
    }
    if (force) {
      const rest = clean(this.buf);
      this.buf = '';
      if (rest) out.push(rest);
    }
    return out;
  }

  private boundaryIndex(force: boolean): number {
    for (let i = 0; i < this.buf.length; i++) {
      const ch = this.buf[i];
      if (ch === '\n') return i;
      if (isClause(ch)) {
        // clause cut only once the chunk is long enough to speak on its own
        const candidate = clean(this.buf.slice(0, i + 1));
        if (candidate.length >= this.softChars) return i;
        continue;
      }
      if (!isTerminator(ch)) continue;
      if (!isBoundary(this.buf, i)) continue;
      const candidate = clean(this.buf.slice(0, i + 1));
      if (candidate.length >= MIN_CHARS) return i;
    }

    if (this.buf.length >= HARD_CHARS) {
      // force a break, preferring the most natural cut available
      const clause = Math.max(
        this.buf.lastIndexOf(',', HARD_CHARS),
        this.buf.lastIndexOf(';', HARD_CHARS),
        this.buf.lastIndexOf(':', HARD_CHARS),
      );
      if (clause >= MIN_CHARS) return clause;
      const space = this.buf.lastIndexOf(' ', HARD_CHARS);
      if (space >= MIN_CHARS) return space;
      return HARD_CHARS - 1;
    }

    return force && clean(this.buf).length > 0 ? this.buf.length - 1 : -1;
  }
}

function isTerminator(ch: string): boolean {
  return ch === '.' || ch === '!' || ch === '?';
}

function isClause(ch: string): boolean {
  return ch === ',' || ch === ';' || ch === ':';
}

function isBoundary(text: string, idx: number): boolean {
  const next = text[idx + 1];
  if (next && !/\s/.test(next)) return false;
  const prev = text[idx - 1];
  const after = text[idx + 1];
  if (prev && /\d/.test(prev) && after && /\d/.test(after)) return false;
  const token = text.slice(Math.max(0, text.lastIndexOf(' ', idx - 1) + 1), idx).toLowerCase();
  if (ABBREVIATIONS.has(token)) return false;
  return true;
}

function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
