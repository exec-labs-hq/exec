import type { NarrationPhase } from '../../../platform/tauri/event-contract.js';
import { turnIdOfMessageKey } from '../../conversations/transcript/public.js';
import { LessonConductor, type ConductorPorts } from './lesson-conductor.js';
import { NarrationLines } from './narration-lines.js';

/** Most lessons kept at once. Past it the oldest is stopped and forgotten. */
const MAX_LESSONS = 16;
/** Bounded wait after `onLesson` for transcript item hydration and `<Lesson>` mount. */
export const LESSON_MOUNT_WAIT_MS = 2_500;
/** Encodes `(stateKey, elementPath)` without `/` collisions while keeping `turn:item#0/0` readable. */
export const encodeLessonKey = (stateKey: string, elementPath: string): string =>
  `${stateKey.replaceAll('%', '%25').replaceAll('/', '%2F')}${elementPath}`;

function decodeLessonStateKey(key: string): string {
  const slash = key.indexOf('/');
  return (slash < 0 ? key : key.slice(0, slash)).replaceAll('%2F', '/').replaceAll('%25', '%');
}

/** Where the lesson being spoken has got to, for the call pill. */
export interface LessonProgress {
  step: number;
  total: number;
}

interface Lesson {
  conversationId: string;
  turnId: string | null;
  conductor: LessonConductor;
  unsubscribe: () => void;
}

interface MountWaiter {
  promise: Promise<void>;
  clear: () => void;
}

interface ConversationEligibility {
  /** Open spoken request ids (`size` is the open request count). */
  openRequests: Set<string>;
  /** Allowed authoring turn ids mapped to the open request ids keeping them eligible. */
  allowedTurns: Map<string, Set<string>>;
  /** Turns whose agent stream has ended; applied once their conductor receives its scenes. */
  closedTurns: Set<string>;
  /** Requests that announced a `<lesson>` and are waiting boundedly for its first `update()`. */
  awaitingMount: Map<string, MountWaiter>;
}

/**
 * Which lessons may be spoken, and the conductor for each.
 *
 * Invariant: a lesson is narrated if and only if it was authored in a turn that a live call
 * started, and ending one request never removes another request's eligibility.
 */
export class LessonVoice {
  private ports: ConductorPorts | null = null;
  private readonly lines = new NarrationLines();
  private readonly conversations = new Map<string, ConversationEligibility>();
  private readonly lessons = new Map<string, Lesson>();
  /** The turns each open request authored, kept past `stopAll` so a stopped lesson can still be traced to its request. */
  private readonly turnsByRequest = new Map<string, Set<string>>();
  private readonly listeners = new Set<() => void>();
  private progress: LessonProgress | null = null;
  /** Start speaking through `ports`. Returns the way to stop, which also ends every lesson. */
  attach(ports: ConductorPorts): () => void {
    this.ports = ports;
    return () => {
      if (this.ports !== ports) return;
      this.stopAll(false);
      this.ports = null;
    };
  }

  /** What the voice reported about a line. */
  readonly hear = (id: string, phase: NarrationPhase): void => this.lines.hear(id, phase);

  /** Registers an open spoken request `requestId` on `conversationId`. */
  begin(conversationId: string, requestId: string): Promise<void> {
    let state = this.conversations.get(conversationId);
    if (!state) {
      state = { openRequests: new Set(), allowedTurns: new Map(), closedTurns: new Set(), awaitingMount: new Map() };
      this.conversations.set(conversationId, state);
    }
    state.openRequests.add(requestId);
    return Promise.resolve();
  }

  /** Authorizes lessons authored by `turnId` while `requestId` remains open on `conversationId`. */
  allowTurn(conversationId: string, requestId: string, turnId: string): void {
    const state = this.conversations.get(conversationId);
    if (!state || !state.openRequests.has(requestId) || !turnId) return;
    let owners = state.allowedTurns.get(turnId);
    if (!owners) {
      owners = new Set();
      state.allowedTurns.set(turnId, owners);
    }
    owners.add(requestId);
    const turns = this.turnsByRequest.get(requestId) ?? new Set<string>();
    turns.add(turnId);
    this.turnsByRequest.set(requestId, turns);
  }

  /** Waits boundedly in `settled` for a lesson of `requestId` to mount and push its first scenes. */
  expectLesson(conversationId: string, requestId: string, mountWaitMs = LESSON_MOUNT_WAIT_MS): void {
    const state = this.conversations.get(conversationId);
    if (!state || !state.openRequests.has(requestId) || state.awaitingMount.has(requestId)) return;
    const alreadyReady = [...this.lessons.values()].some(
      (lesson) =>
        lesson.conversationId === conversationId &&
        lesson.turnId !== null &&
        state.allowedTurns.get(lesson.turnId)?.has(requestId) &&
        (lesson.conductor.getState().total > 0 || lesson.conductor.idle),
    );
    if (alreadyReady) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    const clear = (): void => {
      clearTimeout(timer);
      state.awaitingMount.delete(requestId);
      resolve();
    };
    const timer = setTimeout(clear, mountWaitMs);
    state.awaitingMount.set(requestId, { promise, clear });
  }

  /**
   * The conductor for the lesson under `key`, or null when it is not to be spoken. A lesson already
   * being conducted keeps its conductor across live-to-settled handoffs and tab switches.
   */
  conductorFor(key: string, conversationId: string | null): LessonConductor | null {
    const known = this.lessons.get(key);
    if (known) return known.conductor;
    if (!this.ports || conversationId === null) return null;
    const turnId = turnIdOfMessageKey(decodeLessonStateKey(key));
    const state = this.conversations.get(conversationId);
    if (!turnId || !state || state.openRequests.size === 0 || !state.allowedTurns.has(turnId)) return null;
    const conductor = new LessonConductor(key, this.ports, this.lines);
    const unsubscribe = conductor.subscribe(() => {
      const ready = conductor.getState().total > 0 || conductor.idle;
      if (ready) {
        const current = this.conversations.get(conversationId);
        if (!conductor.idle && current?.closedTurns.has(turnId) && conductor.getState().total > 0) conductor.close();
        for (const reqId of current?.allowedTurns.get(turnId) ?? []) {
          current?.awaitingMount.get(reqId)?.clear();
        }
      }
      this.refresh();
    });
    this.lessons.set(key, { conversationId, turnId, conductor, unsubscribe });
    while (this.lessons.size > MAX_LESSONS) {
      const idleEntry = [...this.lessons.entries()].find(([, lesson]) => lesson.conductor.idle);
      const [evictKey, evictLesson] = idleEntry ?? this.lessons.entries().next().value!;
      evictLesson.unsubscribe();
      evictLesson.conductor.stop(false);
      this.lessons.delete(evictKey);
    }
    this.refresh();
    return conductor;
  }

  /** Winds up lessons authored by `turnId` so `settled` resolves once their queued lines finish. */
  closeTurn(conversationId: string, turnId: string): void {
    this.conversations.get(conversationId)?.closedTurns.add(turnId);
    for (const lesson of this.lessons.values()) {
      if (lesson.conversationId === conversationId && lesson.turnId === turnId && lesson.conductor.getState().total > 0) {
        lesson.conductor.close();
      }
    }
  }

  /** Resolves when no lesson of `conversationId` is being spoken, so a result can be said. */
  async settled(conversationId: string): Promise<void> {
    const state = this.conversations.get(conversationId);
    const mounts = [...(state?.awaitingMount.values() ?? [])].map((waiter) => waiter.promise);
    if (mounts.length > 0) await Promise.all(mounts);
    for (const lesson of this.inConversation(conversationId)) {
      if (lesson.turnId !== null && state?.closedTurns.has(lesson.turnId)) lesson.conductor.close();
    }
    await Promise.all(this.inConversation(conversationId).map((lesson) => lesson.conductor.settled()));
  }

  /**
   * Whether the person ended a lesson of `requestId` before it was heard through, by speaking over it,
   * Escape, the stop button or taking over. What the request has left to say is then stale: they have
   * moved on, and saying it would answer whatever they asked next.
   */
  cutShort(requestId: string): boolean {
    const turns = this.turnsByRequest.get(requestId);
    if (!turns) return false;
    return [...this.lessons.values()].some(
      (lesson) => lesson.turnId !== null && turns.has(lesson.turnId) && lesson.conductor.cutShort,
    );
  }

  /** Releases `requestId` and any turn eligibility owned solely by it once its reports have flushed. */
  async finish(conversationId: string, requestId: string): Promise<void> {
    this.turnsByRequest.delete(requestId);
    const state = this.conversations.get(conversationId);
    if (state) {
      state.openRequests.delete(requestId);
      state.awaitingMount.get(requestId)?.clear();
      for (const [turnId, owners] of state.allowedTurns) {
        owners.delete(requestId);
        if (owners.size === 0) {
          state.allowedTurns.delete(turnId);
          state.closedTurns.delete(turnId);
          for (const lesson of this.lessons.values()) {
            if (lesson.conversationId === conversationId && lesson.turnId === turnId) lesson.conductor.close();
          }
        }
      }
      if (state.openRequests.size === 0 && state.allowedTurns.size === 0) {
        this.conversations.delete(conversationId);
      }
    }
    await this.settled(conversationId);
  }

  /** Stop every lesson, cutting the voice off when `cutVoice` is set. */
  stopAll(cutVoice = true): void {
    for (const state of this.conversations.values()) {
      for (const waiter of state.awaitingMount.values()) waiter.clear();
    }
    this.conversations.clear();
    for (const { conductor } of this.lessons.values()) conductor.stop(cutVoice);
  }

  /** Clears all retained conductors and eligibility on account change or sign-out. */
  reset(): void {
    this.stopAll(false);
    for (const { unsubscribe } of this.lessons.values()) unsubscribe();
    this.lessons.clear();
    this.turnsByRequest.clear();
    this.refresh();
  }
  /** For `useSyncExternalStore`. Changes only when the step or the count does. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly getProgress = (): LessonProgress | null => this.progress;

  /** Whether any lesson is being spoken, so Escape is taken only then and keeps its other meanings. */
  get active(): boolean {
    return [...this.lessons.values()].some((lesson) => !lesson.conductor.idle);
  }

  /** The newest lesson still being spoken and heard from is the one the pill shows. */
  private refresh(): void {
    let next: LessonProgress | null = null;
    for (const { conductor } of this.lessons.values()) {
      const { current, total, audible } = conductor.getState();
      if (current >= 0 && audible && !conductor.idle) next = { step: current + 1, total };
    }
    if (next?.step === this.progress?.step && next?.total === this.progress?.total) return;
    this.progress = next;
    this.listeners.forEach((listener) => listener());
  }

  private inConversation(conversationId: string): Lesson[] {
    return [...this.lessons.values()].filter((lesson) => lesson.conversationId === conversationId);
  }
}

/** The one place lessons are spoken from: there is one voice and one call. */
export const lessonVoice = new LessonVoice();
