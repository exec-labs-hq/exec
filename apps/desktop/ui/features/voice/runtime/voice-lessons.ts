/**
 * Turns a lesson the voice wrote into a lesson the player plays, and tells the model how it went.
 *
 * Why: the steps arrive one at a time while the model is still writing, so the first sentence can
 * be spoken at once; the last arrives with the call that ends the lesson. Each step is checked by
 * the same native rules as a step an agent writes, and a refused one is reported back so the model
 * can say so instead of pretending. Steps are handed on strictly in order, one at a time.
 * How it fits: `useVoiceTools` feeds it `voice:lesson_step` events and the final `explain` call.
 * The player and the shell are ports, so every rule here tests without either.
 */

export interface LessonPorts {
  /** Let a lesson under this key be built and played, for the conversation that owns it if any. */
  begin(key: string, ownerConversationId?: string | null): Promise<void>;
  /** Check and hand one step to the player. Rejects with the reason, written for the model. */
  submit(key: string, step: unknown, title: string | null): Promise<number>;
  /** The model finished writing. Resolves with how many steps the lesson has. */
  finish(key: string): Promise<number>;
  /** Everything has been spoken: take the permission back. */
  close(key: string): Promise<void>;
  /**
   * Cut exactly this lesson short: stop its speech now and take its permission back. Never touches
   * another key. When absent, a plain `close` stands in.
   */
  abort?(key: string): Promise<void>;
}

export interface LessonOutcome {
  ok: boolean;
  steps: number;
  /** Why each refused step was refused, in order. */
  refused: string[];
  /** The lesson was cut short, so the call it answered is over and nothing should be said about it. */
  aborted?: boolean;
}

interface Building {
  chain: Promise<void>;
  /** The conversation the call belonged to when its first step arrived. */
  owner: string | null;
  begun: boolean;
  /** Stopped for good: nothing more may be begun or sent, and the grant is taken back. */
  aborted: boolean;
  /** The normal close, once asked for: it waits for the lesson to be heard. */
  closing: Promise<void> | null;
  /** The immediate stop, once asked for. */
  stopping: Promise<void> | null;
  /** `finish` has been claimed: a repeat must neither finish natively nor answer again. */
  finishing: boolean;
  accepted: number;
  refused: string[];
}

/** Grant keys for lessons the voice wrote, apart from any conversation's. */
export const lessonKey = (callId: string): string => `voice-lesson:${callId}`;

/** How many finished calls are remembered, so a late step for one cannot start a lesson again. */
const RETIRED_LIMIT = 64;

/** Most lessons tracked at once; past it the oldest is cut short. */
const BUILDING_LIMIT = 16;

export class VoiceLessons {
  private readonly building = new Map<string, Building>();
  private readonly retired = new Set<string>();

  constructor(private readonly ports: LessonPorts) {}

  /** One step is complete. Safe to call as fast as steps arrive. */
  step(callId: string, title: string | null, raw: string, owner: string | null = null): void {
    if (this.retired.has(callId)) return;
    const lesson = this.lessonFor(callId, owner);
    lesson.chain = lesson.chain.then(async () => {
      if (lesson.aborted) return;
      try {
        const step: unknown = JSON.parse(raw);
        const normalized =
          typeof step === 'object' && step !== null && !Array.isArray(step) && (step as { clear?: unknown }).clear === undefined
            ? { ...(step as Record<string, unknown>), clear: 'step' }
            : step;
        if (!lesson.begun) {
          // Marked before the wait: a grant that lands after an abort must still be taken back.
          lesson.begun = true;
          await this.ports.begin(lessonKey(callId), lesson.owner);
          if (lesson.aborted) return;
        }
        await this.ports.submit(lessonKey(callId), normalized, title);
        if (lesson.aborted) return;
        lesson.accepted += 1;
      } catch (reason) {
        lesson.refused.push(reason instanceof Error ? reason.message : String(reason));
      }
    });
  }

  /**
   * The model's `explain` call is over: wait for every step, wind the lesson up, and report.
   * A lesson that drew nothing gives its permission back here, as nobody will play it.
   */
  async finish(callId: string): Promise<LessonOutcome> {
    const lesson = this.building.get(callId);
    if (!lesson) {
      // Already wound up or cut short: say nothing. Never seen at all: the model wrote no steps.
      const gone = this.retired.has(callId);
      this.retire(callId);
      return { ok: false, steps: 0, refused: [], ...(gone ? { aborted: true } : {}) };
    }
    // A repeated final event is suppressed: the first one answers, once.
    if (lesson.finishing) return { ok: false, steps: 0, refused: [], aborted: true };
    lesson.finishing = true;
    await lesson.chain;
    if (lesson.aborted) return { ok: false, steps: 0, refused: lesson.refused, aborted: true };
    this.retire(callId);
    if (!lesson.begun || lesson.accepted === 0) {
      await this.close(callId);
      return { ok: false, steps: 0, refused: lesson.refused };
    }
    // The lesson stays tracked from here until its close settles, so an abort can always find it.
    let steps: number;
    try {
      steps = await this.ports.finish(lessonKey(callId));
    } catch (reason) {
      const aborted = lesson.aborted;
      await this.abort(callId);
      const refused = [...lesson.refused, reason instanceof Error ? reason.message : String(reason)];
      return { ok: false, steps: 0, refused, ...(aborted ? { aborted } : {}) };
    }
    if (lesson.aborted) return { ok: false, steps: 0, refused: lesson.refused, aborted: true };
    return { ok: true, steps, refused: lesson.refused };
  }

  /** The lesson has been heard, or the call ended: take the permission back. Safe to repeat. */
  close(callId: string): Promise<void> {
    const lesson = this.building.get(callId);
    if (!lesson) return this.ports.close(lessonKey(callId)).catch(() => undefined);
    return this.closeOnce(callId, lesson);
  }

  /** The call's lesson was cut short: stop it now and take the permission back. Safe to repeat. */
  abort(callId: string): Promise<void> {
    this.retire(callId);
    const lesson = this.building.get(callId);
    if (!lesson) return Promise.resolve();
    lesson.aborted = true;
    lesson.stopping ??= lesson.chain
      .then(async () => {
        if (!lesson.begun) return;
        if (this.ports.abort) await Promise.all([this.ports.abort(lessonKey(callId)).catch(() => undefined), lesson.closing]);
        else await this.closeOnce(callId, lesson);
      })
      .finally(() => this.forget(callId, lesson));
    return lesson.stopping;
  }

  /** Every lesson in progress, even one already finished but still being heard, is cut short. */
  async cancelAll(): Promise<void> {
    await Promise.all([...this.building.keys()].map((callId) => this.abort(callId)));
  }

  /** Waits for any step in flight, so a grant that lands late is also closed, and closes it once. */
  private closeOnce(callId: string, lesson: Building): Promise<void> {
    lesson.closing ??= lesson.chain
      .then(() => (lesson.begun ? this.ports.close(lessonKey(callId)) : undefined))
      .catch(() => undefined)
      .finally(() => { if (lesson.aborted === false) this.forget(callId, lesson); });
    return lesson.closing;
  }

  private forget(callId: string, lesson: Building): void {
    if (this.building.get(callId) === lesson) this.building.delete(callId);
  }

  private retire(callId: string): void {
    this.retired.add(callId);
    if (this.retired.size > RETIRED_LIMIT) {
      const oldest = this.retired.values().next().value;
      if (oldest !== undefined) this.retired.delete(oldest);
    }
  }

  private lessonFor(callId: string, owner: string | null): Building {
    let lesson = this.building.get(callId);
    if (!lesson) {
      if (this.building.size >= BUILDING_LIMIT) {
        const oldest = this.building.keys().next().value;
        if (oldest !== undefined) {
          // The stop retains its own entry until cleanup settles; admission need not wait for it.
          void this.abort(oldest);
          this.building.delete(oldest);
        }
      }
      lesson = { finishing: false, chain: Promise.resolve(), owner, begun: false, aborted: false, closing: null, stopping: null, accepted: 0, refused: [] };
      this.building.set(callId, lesson);
    }
    return lesson;
  }
}
