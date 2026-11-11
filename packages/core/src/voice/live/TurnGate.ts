/**
 * Guards one voice turn against false triggers and mid-sentence server-side VAD cuts.
 *
 * Why: accidental key taps, silent holds, clicks, coughs, and fan noise should not dial a billed
 * call or send a turn-ending silence tail. Once speech is confirmed, holding push-to-talk through a
 * thinking pause should cap forwarded silence at 200 ms so the server does not endpoint mid-thought.
 */

import { rms } from './level.js';
import { LIVE_BYTES_PER_MS } from './protocol.js';

const SPEECH_RMS = 700;
const HIGH_SPEECH_RMS = 3200;
const PAUSE_SILENCE_RMS = 250;
const LEAD_IN_MS = 200;
const UNCONFIRMED_SILENCE_RESET_MS = 160;
/** Unconfirmed audio kept even while it sounds like speech but nothing confirms it. */
export const MAX_UNCONFIRMED_MS = 2000;
export const MAX_PAUSE_SILENCE_MS = 200;

export class TurnGate {
  private pushToTalk = false;
  private minSpeechMs = 0;
  private confirmed = true;
  private hasSpeech = false;
  private vadDetected = false;
  private voicedMs = 0;
  private highVoicedMs = 0;
  private silenceMs = 0;
  private pauseSilenceMs = 0;
  private pending: Buffer[] = [];
  private pendingBytes = 0;

  open(pushToTalk: boolean, minSpeechMs: number): void {
    this.reset();
    this.pushToTalk = pushToTalk;
    this.minSpeechMs = minSpeechMs;
    this.confirmed = minSpeechMs <= 0;
  }

  markSpeechDetected(): void {
    this.vadDetected = true;
  }

  push(pcm: Buffer): Buffer[] {
    const frameMs = pcm.length / LIVE_BYTES_PER_MS;
    const level = rms(pcm);
    if (level >= SPEECH_RMS) {
      this.hasSpeech = true;
      this.voicedMs += frameMs;
      if (level >= HIGH_SPEECH_RMS) this.highVoicedMs += frameMs;
      this.silenceMs = 0;
    } else {
      this.silenceMs += frameMs;
      if (!this.confirmed && this.silenceMs >= UNCONFIRMED_SILENCE_RESET_MS) {
        this.voicedMs = 0;
        this.highVoicedMs = 0;
        this.vadDetected = false;
      }
    }

    if (!this.confirmed) {
      this.pending.push(pcm);
      this.pendingBytes += pcm.length;
      this.trimPending(this.voicedMs === 0 ? LEAD_IN_MS : MAX_UNCONFIRMED_MS);
      return this.flushIfConfirmed();
    }

    if (this.pushToTalk && this.hasSpeech) {
      if (level < PAUSE_SILENCE_RMS) {
        if (this.pauseSilenceMs >= MAX_PAUSE_SILENCE_MS) return [];
        this.pauseSilenceMs += frameMs;
        return [pcm];
      }
      this.pauseSilenceMs = 0;
    }
    return [pcm];
  }

  /** Keep only the newest `ms` of unconfirmed audio, so noise that never confirms stays bounded. */
  private trimPending(ms: number): void {
    const limit = ms * LIVE_BYTES_PER_MS;
    while (this.pendingBytes > limit && this.pending.length > 1) {
      this.pendingBytes -= (this.pending.shift() as Buffer).length;
    }
    const only = this.pending[0];
    if (only && this.pendingBytes > limit) {
      this.pending[0] = only.subarray(only.length - limit);
      this.pendingBytes = limit;
    }
  }

  flushIfConfirmed(): Buffer[] {
    if (this.confirmed || this.voicedMs < this.minSpeechMs || !(this.vadDetected || this.highVoicedMs >= this.minSpeechMs)) {
      return [];
    }
    this.confirmed = true;
    this.pauseSilenceMs = 0;
    const flushed = this.pending;
    this.pending = [];
    this.pendingBytes = 0;
    return flushed;
  }

  shouldSendTail(): boolean {
    return this.confirmed;
  }

  reset(): void {
    this.pushToTalk = false;
    this.minSpeechMs = 0;
    this.confirmed = true;
    this.hasSpeech = false;
    this.vadDetected = false;
    this.voicedMs = 0;
    this.highVoicedMs = 0;
    this.silenceMs = 0;
    this.pauseSilenceMs = 0;
    this.pending = [];
    this.pendingBytes = 0;
  }
}
