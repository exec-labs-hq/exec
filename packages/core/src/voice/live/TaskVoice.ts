/**
 * A task's progress and result, told to the voice, only when nobody is talking over anybody.
 *
 * Why: the service speaks an update the moment it is sent. While the person holds the key or is
 * speaking, nothing is played (see `Playback`), so an update sent then is spoken into nothing. While
 * the voice is itself mid-sentence, an update cuts it off mid-word and starts another reply, which is
 * heard as the voice breaking up. So a result is held until the person has finished, the old reply has
 * gone by, and the voice is quiet, then told once. Progress is only worth hearing now, so it is dropped
 * instead of held. The service speaks an update about the whole call, not one request, so each line
 * says what it is about.
 *
 * Plain English: if you are talking, or the voice is still talking, the answer waits for its turn.
 */

import type { LiveSession } from './LiveSession.js';
import type { Playback } from './Playback.js';
import type { AppendKind } from './protocol.js';

/** More results than this waiting means the person has been talking for a long time; the oldest goes. */
const MAX_HELD = 8;

export class TaskVoice {
  private held: Array<{ delegationId: string | null; content: string }> = [];

  constructor(
    private readonly session: LiveSession,
    private readonly floor: Pick<Playback, 'open' | 'speaking' | 'pending' | 'responding' | 'expectVoice'>,
    private readonly personTalking: () => boolean = () => false,
  ) {}

  /** Nobody has the floor, and the voice is neither audible nor about to be: an update would be heard whole. */
  private get quiet(): boolean {
    return this.floor.open && !this.personTalking() && !this.floor.speaking && !this.floor.pending && !this.floor.responding;
  }

  append(kind: AppendKind, delegationId: string | null, content: string): void {
    // Background news makes no sound, so it only needs the floor to be free.
    if (kind !== 'commentary' ? (this.floor.open && !this.personTalking()) : (this.quiet && this.held.length === 0)) {
      this.send(kind, delegationId, content);
      return;
    }
    if (kind !== 'commentary') return;
    if (this.held.length >= MAX_HELD) this.held.shift();
    this.held.push({ delegationId, content });
  }

  /** The person finished or the voice went quiet: tell what came in meanwhile, as one update. Safe to call often. */
  release(): void {
    if (this.held.length === 0 || !this.quiet) return;
    const [first, ...rest] = this.held.splice(0);
    const content = [first!.content, ...rest.map((item) => `Another update: ${item.content}`)].join(' ');
    this.send('commentary', first!.delegationId, content);
  }

  /** The call is over: nothing held will be said. */
  clear(): void {
    this.held = [];
  }

  private send(kind: AppendKind, delegationId: string | null, content: string): void {
    if (kind === 'commentary') this.floor.expectVoice();
    this.session.append(kind, delegationId, kind === 'commentary' ? `Update on the work you started: ${content}` : content);
  }
}
