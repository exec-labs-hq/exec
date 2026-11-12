/**
 * Stages `gpt-live-1` reply audio while the user physically holds the Push-To-Talk hotkey.
 *
 * Why: `gpt-live-1` runs continuous server-side turn detection with no "hold floor" frame. During a
 * multi-second PTT hold (e.g. 5-8s before hold-to-lock), two things happen on the wire:
 * 1. If the user finishes speaking 0.5-1.5s before lifting their finger, `gpt-live-1` begins
 *    streaming the real answer before key release. Dropping those chunks clips the opening words so
 *    the user hears the sentence from the middle; playing them immediately talks over a held key.
 * 2. If the user pauses mid-thought while still holding PTT and then continues speaking, `gpt-live-1`
 *    may start a premature reply during the pause and abort it once the new words arrive.
 *
 * Invariant: stage voiced reply chunks in arrival order while PTT is held; discard a staged reply if
 * user speech transcribed *after* `startedAtInputMs` (`endMs > startedAtInputMs`) proves the user
 * kept talking; otherwise flush every staged chunk from word 1 on key release or hold-to-lock.
 */

import { rms } from './level.js';
import { LIVE_BYTES_PER_MS } from './protocol.js';

const LOUD_RMS = 300;
/** Exceeds the 10s hold-to-lock window while bounding memory strictly (< 600 KiB). */
const MAX_STAGED_BYTES = 12_000 * LIVE_BYTES_PER_MS;
const WORD = /[\p{L}\p{N}]/u;

export class PttReplyStage {
  private chunks: Buffer[] = [];
  private bytes = 0;
  private startedAtInputMs: number | null = null;
  private droppingStale = false;
  private dropUntilMs = 0;
  private bracketDepth = 0;

  get hasStaged(): boolean {
    return this.chunks.length > 0;
  }

  push(pcm: Buffer, sentInputMs: number, nowMs: number): void {
    if (pcm.length === 0) return;
    const voiced = rms(pcm) >= LOUD_RMS;
    if (this.droppingStale) {
      if (!voiced || nowMs >= this.dropUntilMs) this.droppingStale = false;
      if (!voiced || this.droppingStale) return;
    }
    if (this.startedAtInputMs === null) {
      if (!voiced) return;
      this.startedAtInputMs = sentInputMs;
    }
    if (this.bytes + pcm.length <= MAX_STAGED_BYTES) {
      this.chunks.push(pcm);
      this.bytes += pcm.length;
    }
  }

  hearUserTranscript(text: string, endMs: number, nowMs: number, graceMs: number): void {
    let spokeWord = false;
    for (const ch of text) {
      if (ch === '[' || ch === '(') this.bracketDepth += 1;
      else if (ch === ']' || ch === ')') this.bracketDepth = Math.max(0, this.bracketDepth - 1);
      else if (this.bracketDepth === 0 && WORD.test(ch)) spokeWord = true;
    }
    if (!spokeWord || !Number.isFinite(endMs)) return;
    if (this.startedAtInputMs !== null && endMs > this.startedAtInputMs) {
      this.chunks = [];
      this.bytes = 0;
      this.startedAtInputMs = null;
      this.droppingStale = true;
      this.dropUntilMs = nowMs + graceMs;
    }
  }

  flush(): Buffer[] {
    const out = this.chunks;
    this.reset();
    return out;
  }

  reset(): void {
    this.chunks = [];
    this.bytes = 0;
    this.startedAtInputMs = null;
    this.droppingStale = false;
    this.dropUntilMs = 0;
    this.bracketDepth = 0;
  }
}
