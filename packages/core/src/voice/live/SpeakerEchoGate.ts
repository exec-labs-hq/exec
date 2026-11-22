/**
 * Shields the hands-free uplink from speaker self-echo while Exec is speaking, without clipping
 * genuine human barge-in.
 *
 * Why: on built-in laptop speakers + microphone with `ship_all: true`, residual nonlinear speaker
 * bleed during playback triggers Gemini's upstream VAD (`interrupted: true`) and causes the model
 * to transcribe and repeatedly try to answer its own voice. While speaker audio is active (plus a
 * brief room-reverb tail) and local Silero VAD reports no human speech, this gate sends exact-size
 * comfort silence to preserve uplink pacing while retaining a bounded pre-roll ring so the opening
 * syllable of a real barge-in ships intact the instant `speech_start` fires.
 */
import { rms } from './level.js';
import { LIVE_BYTES_PER_MS } from './protocol.js';

/** Covers Silero's 120ms confirmation window plus lead-in consonant (< 12 KiB). */
const MAX_PREROLL_BYTES = 240 * LIVE_BYTES_PER_MS;
/** Brief room-reverb decay after speaker output finishes draining. */
const REVERB_TAIL_MS = 250;
/** Post-AEC speaker bleed stays well below this; louder frames are direct voice even without VAD. */
const MAX_ECHO_SHIELD_RMS = 3_000;
export class SpeakerEchoGate {
  private preroll: Buffer[] = [];
  private prerollBytes = 0;
  private tailUntilMs = 0;
  private wasSpeakerActive = false;

  /** Note speaker playback activity so room reverb decays before raw unvoiced frames resume. */
  observeSpeaker(active: boolean, nowMs = performance.now()): void {
    if (active) {
      this.wasSpeakerActive = true;
      this.tailUntilMs = nowMs + REVERB_TAIL_MS;
      return;
    }
    if (this.wasSpeakerActive) {
      this.wasSpeakerActive = false;
      this.tailUntilMs = nowMs + REVERB_TAIL_MS;
    }
  }

  /** Filter one hands-free mic frame; returns frames to ship in order (silence, pre-roll + live, or live). */
  filter(
    pcm: Buffer,
    opts: { pushToTalk: boolean; speakerActive: boolean; vadTalking: boolean; hasVad: boolean; nowMs?: number },
  ): Buffer[] {
    if (pcm.length === 0) return [];
    const nowMs = opts.nowMs ?? performance.now();
    this.observeSpeaker(opts.speakerActive, nowMs);
    const shielding = !opts.pushToTalk
      && opts.hasVad
      && !opts.vadTalking
      && (opts.speakerActive || nowMs < this.tailUntilMs)
      && rms(pcm) < MAX_ECHO_SHIELD_RMS;
    if (!shielding) {
      if (this.preroll.length === 0) return [pcm];
      const out = this.flush();
      out.push(pcm);
      return out;
    }

    this.pushPreroll(pcm);
    return [Buffer.alloc(pcm.length)];
  }

  /** Drain buffered pre-roll frames immediately when `speech_start` confirms human speech. */
  flush(): Buffer[] {
    if (this.preroll.length === 0) return [];
    const out = this.preroll;
    this.preroll = [];
    this.prerollBytes = 0;
    return out;
  }

  reset(): void {
    this.preroll = [];
    this.prerollBytes = 0;
    this.tailUntilMs = 0;
    this.wasSpeakerActive = false;
  }

  private pushPreroll(pcm: Buffer): void {
    const copy = Buffer.from(pcm);
    this.preroll.push(copy);
    this.prerollBytes += copy.length;
    while (this.prerollBytes > MAX_PREROLL_BYTES && this.preroll.length > 1) {
      const evicted = this.preroll.shift()!;
      this.prerollBytes -= evicted.length;
    }
  }
}
