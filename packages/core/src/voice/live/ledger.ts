/**
 * What was said, in order, so a delegation can be turned back into the person's request.
 *
 * Why: with client delegation, `session.delegation.created` carries only an id and a time. The
 * words come from the transcript events, so Exec must keep them. This file is that memory: bounded,
 * ordered by the session clock, and able to say "what did the person say since I last acted".
 *
 * Plain English: a short notebook of the conversation that can answer "what did they just ask?".
 */

export interface Fragment {
  role: 'user' | 'assistant';
  text: string;
  startMs: number;
  endMs: number;
}

/** Enough history to resolve "yes", "no, Thursday" and "do the other one", and no more. */
const MAX_FRAGMENTS = 400;

export class TranscriptLedger {
  private fragments: Fragment[] = [];
  /** Session time up to which user speech has already become a request. */
  private consumedUntilMs = 0;

  add(fragment: Fragment): void {
    this.fragments.push(fragment);
    // The service sends fragments in order, but order is cheap to guarantee and a late one must
    // not scramble a sentence.
    if (this.fragments.length > 1 && fragment.startMs < this.fragments[this.fragments.length - 2]!.startMs) {
      this.fragments.sort((a, b) => a.startMs - b.startMs);
    }
    if (this.fragments.length > MAX_FRAGMENTS) {
      this.fragments.splice(0, this.fragments.length - MAX_FRAGMENTS);
    }
  }

  /** The end of the last user word heard, so a caller can tell when transcription has caught up. */
  get lastUserEndMs(): number {
    for (let i = this.fragments.length - 1; i >= 0; i -= 1) {
      const fragment = this.fragments[i]!;
      if (fragment.role === 'user') return fragment.endMs;
    }
    return 0;
  }

  /**
   * Everything the person has said that no request has used yet, then mark it used. An empty
   * string means there was nothing new to act on.
   *
   * Not cut at the delegation's `offset_ms`: the service decides to delegate while the last words
   * are still being transcribed (measured: the final fragment arrives after the offset), so the
   * request is whatever the person said since the last one.
   */
  takeUserRequest(): string {
    const fresh = this.fragments.filter((f) => f.role === 'user' && f.startMs >= this.consumedUntilMs);
    if (fresh.length === 0) return '';
    this.consumedUntilMs = Math.max(this.consumedUntilMs, ...fresh.map((f) => f.endMs));
    return fresh.map((f) => f.text).join('').replace(/\s+/g, ' ').trim();
  }

  /** The recent exchange as plain lines, oldest first, for the agent's context. */
  recent(limit = 12): string[] {
    const turns: { role: Fragment['role']; text: string }[] = [];
    for (const fragment of this.fragments) {
      const last = turns[turns.length - 1];
      if (last?.role === fragment.role) last.text += fragment.text;
      else turns.push({ role: fragment.role, text: fragment.text });
    }
    return turns.slice(-limit).map((turn) => `${turn.role}: ${turn.text.replace(/\s+/g, ' ').trim()}`);
  }
}
