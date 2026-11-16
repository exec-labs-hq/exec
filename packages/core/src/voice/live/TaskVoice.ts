/**
 * A task's progress and result, told to the voice, only when nobody is talking over anybody.
 *
 * Why: the service speaks an update the moment it is sent. While the person holds the key or is
 * speaking, nothing is played (see `Playback`), so an update sent then is spoken into nothing. While
 * the voice is itself mid-sentence, an update cuts it off mid-word and starts another reply, which is
 * heard as the voice breaking up. So a result is held until the person has finished, the old reply has
 * gone by, and the voice is quiet, then told once. Progress is only worth hearing now, so it is dropped
 * instead of held; a progress `status` note is the same: said now, only if nothing else is going on, and
 * never more often than `STATUS_GAP_MS` across every task. The service speaks an update about the whole
 * call, not one request, so each line says what it is about.
 *
 * Plain English: if you are talking, or the voice is still talking, the answer waits for its turn.
 */

import type { LiveSession } from './LiveSession.js';
import type { CommentaryOutcome } from './sessionTypes.js';
import type { Playback } from './Playback.js';
import type { AppendKind } from './protocol.js';

/** More results than this waiting means the person has been talking for a long time; the oldest goes. */
const MAX_HELD = 8;
/** A result the API had no room for is offered again this many times in all, then given up on. */
const MAX_ATTEMPTS = 3;
/** A refused result is offered again after this long, not sooner: the API's queue needs time to drain. */
const RETRY_MS = 2_000;
/** The only refusal that passes: the API's queue was full of earlier updates. Anything else would be refused again. */
const RETRYABLE = 'commentary_queue_full';
/** Progress notes are said at most this often across all tasks: enough to follow the work, never a monologue. */
export const STATUS_GAP_MS = 10_000;

interface Held {
  delegationId: string | null;
  content: string;
  /** Times the API has already refused this text. */
  refusals: number;
}

export class TaskVoice {
  private held: Held[] = [];
  private retry: ReturnType<typeof setTimeout> | null = null;
  private lastStatusAt = -Infinity;

  constructor(
    private readonly session: Pick<LiveSession, 'append' | 'speak'>,
    private readonly floor: Pick<Playback, 'open' | 'speaking' | 'pending' | 'responding' | 'expectVoice' | 'abandonExpected'>,
    private readonly personTalking: () => boolean = () => false,
    /** A result will not be spoken: for the host log, never the words. */
    private readonly onLost: (reason: 'held_overflow' | 'refused' | 'retries_exhausted') => void = () => undefined,
    private readonly now: () => number = Date.now,
  ) {}

  /** Nobody has the floor, and the voice is neither audible nor about to be: an update would be heard whole. */
  private get quiet(): boolean {
    return this.floor.open && !this.personTalking() && !this.floor.speaking && !this.floor.pending && !this.floor.responding;
  }

  append(kind: AppendKind, delegationId: string | null, content: string): void {
    if (kind === 'status') {
      this.status(delegationId, content);
      return;
    }
    // Background news makes no sound, so it only needs the floor to be free.
    if (kind !== 'commentary') {
      if (this.floor.open && !this.personTalking()) this.session.append(kind, delegationId, content);
      return;
    }
    if (this.quiet && this.held.length === 0) {
      this.say(delegationId, content, 0);
      return;
    }
    this.hold({ delegationId, content, refusals: 0 });
  }

  /**
   * The person finished or the voice went quiet: tell what came in meanwhile, as one update. Safe to
   * call often. Only results the API has refused the same number of times are told together, so a
   * result's retry allowance is never spent by, or on behalf of, another's. While a refusal cools off
   * nothing is told: the API's queue is full of earlier updates and needs time, not another try.
   */
  release(): void {
    if (this.held.length === 0 || this.retry !== null || !this.quiet) return;
    const sameAge = this.held.findIndex((item) => item.refusals !== this.held[0]!.refusals);
    const [first, ...rest] = this.held.splice(0, sameAge === -1 ? this.held.length : sameAge);
    const content = [first!.content, ...rest.map((item) => `Another update: ${item.content}`)].join(' ');
    this.say(first!.delegationId, content, first!.refusals);
  }

  /**
   * A note on what the agent is doing, said in the voice's own words. Never held: by the time the floor
   * is free it is stale, so a busy voice, a result waiting to be told, or a note said a moment ago drops it.
   */
  private status(delegationId: string | null, content: string): void {
    const text = content.trim();
    if (text === '') return;
    const at = this.now();
    if (!this.quiet || this.held.length > 0 || this.retry !== null || at - this.lastStatusAt < STATUS_GAP_MS) return;
    this.lastStatusAt = at;
    // No reserve: the voice may drop the note, and a reserve held for audio that never comes would delay a result.
    // A result sent right behind it is queued after it by the service, so the two cannot talk over each other.
    this.session.append('status', delegationId, text);
  }

  /** The call is over: nothing held will be said. */
  clear(): void {
    this.held = [];
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  private hold(item: Held): void {
    if (this.held.length >= MAX_HELD) {
      // Bounded: a person who has talked for a long time loses the oldest result, and the host log says so.
      this.held.shift();
      this.onLost('held_overflow');
    }
    this.held.push(item);
  }

  private say(delegationId: string | null, content: string, refusals: number): void {
    const reserved = this.floor.expectVoice();
    // The API says when it has no room. Its answer arrives after the reserve was made, so a refusal must undo it.
    void this.session.speak(delegationId, content, true).then((outcome) => this.settle(outcome, delegationId, refusals, reserved));
  }

  private settle(outcome: CommentaryOutcome, delegationId: string | null, refusals: number, reserved: number): void {
    if (outcome.status !== 'refused') return;
    // The queue is settled before the reserve is given back: giving it back asks the voice to release
    // held results at once, and that must see this one, first in line and cooling off.
    this.requeue(outcome, delegationId, refusals);
    this.floor.abandonExpected(reserved);
  }

  private requeue(outcome: Extract<CommentaryOutcome, { status: 'refused' }>, delegationId: string | null, refusals: number): void {
    if (outcome.code !== RETRYABLE) { this.onLost('refused'); return; }
    if (refusals + 1 >= MAX_ATTEMPTS) { this.onLost('retries_exhausted'); return; }
    if (this.held.length >= MAX_HELD) { this.onLost('held_overflow'); return; }
    // First in line again, so the order in which results were produced is kept.
    this.held.unshift({ delegationId, content: outcome.remaining, refusals: refusals + 1 });
    this.retry ??= setTimeout(() => { this.retry = null; this.release(); }, RETRY_MS);
  }
}
