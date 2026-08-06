/**
 * audioClaim - one claim on one full-duplex audio device.
 *
 * Feature: 2026-07-27-realtime-voice-host (T6.B).
 * Decision: planning/decisions/2026-07-27-single-audio-claim.md.
 *
 * There is one microphone and one speaker, so exactly one claim may exist at a
 * time, and the holder can be any surface, not only a chat conversation. This
 * is the generalisation of `DialogueController`'s existing session-scoped claim
 * (`voiceTarget` / `claimedSessionId` / `audioClaimEpoch`): a `VoiceClaimant`
 * is identified by a surface plus an id and satisfies a two-method interface,
 * so a thread session, an ambient overlay, and the CLI can all hold the claim.
 *
 * The epoch is the correctness core, not bookkeeping: every audio frame and
 * playback job carries the epoch it was issued under, and anything stale is
 * dropped. That is what prevents audio captured for one surface arriving after
 * another surface took the mic, which would be a cross-conversation leak.
 *
 * The claim is deliberately never persisted (see the decision record): it
 * describes live hardware, not a committed decision, and auto-resuming a
 * microphone after a crash is a privacy problem, not a feature.
 */

export type VoiceSurface = 'thread' | 'ambient' | 'cli';

export type ClaimLostReason = 'preempted' | 'released' | 'device_lost' | 'error';

export interface VoiceClaimant {
  readonly surface: VoiceSurface;
  readonly id: string;
  /** Audio arrives here while this claimant holds the claim. */
  onAudioFrame(pcm: Buffer, epoch: number): void;
  /** Called exactly once when the claim ends. Capture is already discarded. */
  onClaimLost(reason: ClaimLostReason): void;
}

export interface AudioClaim {
  readonly epoch: number;
  readonly claimant: VoiceClaimant;
  readonly acquiredAt: number;
}

export interface ClaimChange {
  surface: VoiceSurface;
  id: string;
  reason: ClaimLostReason | 'acquired';
  epoch: number;
}

/** Single-slot, epoch-guarded audio claim arbiter. Dependency-free by design
 * so the single most safety-relevant invariant in the audio path is testable
 * in isolation. */
export class AudioClaimArbiter {
  private claim: AudioClaim | null = null;
  private epochCounter = 0;

  constructor(
    private readonly now: () => number = () => Date.now(),
    /** Observability hook so a preemption is never silent to the UI. */
    private readonly onChange?: (change: ClaimChange) => void,
  ) {}

  /** The epoch a live claim is issued under, or null when nothing holds it. */
  get currentEpoch(): number | null {
    return this.claim?.epoch ?? null;
  }

  get holder(): VoiceClaimant | null {
    return this.claim?.claimant ?? null;
  }

  /** Grant the claim to `claimant`, preempting any current holder.
   *
   * Preemption is unconditional, immediate, and discarding: the previous
   * holder is told its capture is gone (`onClaimLost('preempted')`) rather than
   * asked to finish. Negotiating over a physical device is how two things end
   * up listening at once. Returns the new epoch. */
  acquire(claimant: VoiceClaimant): number {
    const previous = this.claim;
    this.epochCounter += 1;
    const epoch = this.epochCounter;
    this.claim = { epoch, claimant, acquiredAt: this.now() };

    if (previous) {
      previous.claimant.onClaimLost('preempted');
      this.emit(previous.claimant, 'preempted', previous.epoch);
    }
    this.emit(claimant, 'acquired', epoch);
    return epoch;
  }

  /** Release the current claim. Idempotent; a double release is a no-op. */
  release(reason: ClaimLostReason = 'released'): void {
    const current = this.claim;
    if (!current) return;
    // Invalidate before notifying, so a callback that inspects the arbiter sees
    // no live claim.
    this.claim = null;
    current.claimant.onClaimLost(reason);
    this.emit(current.claimant, reason, current.epoch);
  }

  /** Deliver an audio frame to the current holder, but only if it was issued
   * under the live epoch. A frame from a stale epoch is dropped: it belongs to
   * a claim that has since been preempted or released. */
  deliver(pcm: Buffer, epoch: number): boolean {
    if (!this.claim || epoch !== this.claim.epoch) return false;
    this.claim.claimant.onAudioFrame(pcm, epoch);
    return true;
  }

  /** True when an operation issued under `epoch` is still current. Callers gate
   * playback jobs on this so audio for a preempted claim never reaches the
   * speaker. */
  isCurrent(epoch: number): boolean {
    return this.claim?.epoch === epoch;
  }

  private emit(claimant: VoiceClaimant, reason: ClaimChange['reason'], epoch: number): void {
    this.onChange?.({ surface: claimant.surface, id: claimant.id, reason, epoch });
  }
}
