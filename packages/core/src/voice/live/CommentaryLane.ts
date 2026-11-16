/**
 * Sends spoken updates to the API in order, and reports what became of each.
 *
 * Why: the API refuses an update it has no room for, and says which one. A caller that has to act on
 * that (retry a worker's result, give up on a lesson line) needs the outcome per update and, for a
 * long update sent as several chunks, exactly which text was not accepted. So chunks go one at a
 * time, each but the last waiting for its answer, and the last frees the lane as soon as it is sent:
 * a one-chunk update, nearly all of them, never waits behind another's answer. An update whose
 * answer never arrives counts as sent, since sending it again could say it twice.
 * How it fits: `LiveSession` owns one, hands it the socket and feeds it the API's answers.
 */

import { appendFrame, chunkForAppend } from './protocol.js';
import type { CommentaryOutcome } from './sessionTypes.js';

/** The API answers an append at once; a missing answer means a broken line, not a refusal. */
const ANSWER_WAIT_MS = 5_000;
/** Updates waiting behind the one in flight. Callers hold far fewer; this is the hard stop. */
const MAX_BACKLOG = 16;

export interface CommentaryLaneDeps {
  /** Whether the call is up, so there is something to send on. */
  isLive(): boolean;
  send(frame: string): void;
  nextEventId(): string;
}

type Job = (release: () => void) => void;

export class CommentaryLane {
  private readonly jobs: Job[] = [];
  private busy = false;
  /** An append waiting for the API's answer: `null` accepted, a code refused, `'closed'` call over. */
  private readonly answers = new Map<string, (answer: string | null) => void>();

  constructor(private readonly deps: CommentaryLaneDeps) {}

  /** Say `content`, about `target` (a delegation, or `null` for the whole call). `result` marks a worker's report. */
  speak(target: string | null, content: string, result = false): Promise<CommentaryOutcome> {
    return new Promise((resolve) => {
      if (this.jobs.length >= MAX_BACKLOG) {
        resolve({ status: 'refused', remaining: content, code: 'client_backlog' });
        return;
      }
      this.jobs.push((release) => this.send(target, content, result, resolve, release));
      this.pump();
    });
  }

  /** The API answered an append. True when it was one of this lane's, which then owns the answer. */
  answer(eventId: string, code: string | null): boolean {
    const settle = this.answers.get(eventId);
    settle?.(code);
    return settle !== undefined;
  }

  /** The call is over: every update still waiting reports that. */
  closeAll(): void {
    for (const settle of [...this.answers.values()]) settle('closed');
  }

  private pump(): void {
    if (this.busy) return;
    const job = this.jobs.shift();
    if (!job) return;
    this.busy = true;
    job(() => { this.busy = false; this.pump(); });
  }

  private send(target: string | null, content: string, result: boolean, resolve: (outcome: CommentaryOutcome) => void, release: () => void): void {
    const chunks = chunkForAppend(content);
    const outcome = (code: string | null, from: number): CommentaryOutcome =>
      code === null ? { status: 'sent' }
        : code === 'closed' ? { status: 'closed' }
          : { status: 'refused', remaining: chunks.slice(from).join(' '), code };
    const step = (i: number): void => {
      if (i >= chunks.length) { resolve({ status: 'sent' }); release(); return; }
      if (!this.deps.isLive()) { resolve({ status: 'closed' }); release(); return; }
      const id = this.deps.nextEventId();
      const answer = this.awaitAnswer(id);
      this.deps.send(appendFrame('commentary', id, target, chunks[i]!, result));
      if (i === chunks.length - 1) { release(); void answer.then((code) => resolve(outcome(code, i))); return; }
      void answer.then((code) => {
        if (code === null) step(i + 1);
        else { resolve(outcome(code, i)); release(); }
      });
    };
    step(0);
  }

  private awaitAnswer(id: string): Promise<string | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.answers.delete(id); resolve(null); }, ANSWER_WAIT_MS);
      timer.unref?.();
      this.answers.set(id, (answer) => { clearTimeout(timer); this.answers.delete(id); resolve(answer); });
    });
  }
}
