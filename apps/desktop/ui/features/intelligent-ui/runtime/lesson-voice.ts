import type { NarrationPhase } from '../../../platform/tauri/event-contract.js';
import { LessonConductor, type ConductorPorts } from './lesson-conductor.js';
import { NarrationLines } from './narration-lines.js';

/** Most lessons kept at once. Past it the oldest is stopped and forgotten. */
const MAX_LESSONS = 16;

/** Where the lesson being spoken has got to, for the call pill. */
export interface LessonProgress {
  step: number;
  total: number;
}

interface Lesson {
  conversationId: string;
  conductor: LessonConductor;
}

/**
 * Which lessons may be spoken, and the conductor for each.
 *
 * Why: only a request the person spoke is narrated. A lesson in a typed chat, or an old one shown
 * again, must stay silent, so a lesson is spoken only while a spoken request is being worked on in
 * its conversation. The conductor outlives the view that shows it: a transcript row can unmount
 * (tab switch, a streaming reply turning into a saved one) and the lesson must neither restart
 * nor fall silent.
 * How it fits: the voice side of the Console calls `begin`, `settled` and `finish` around a
 * spoken request; `Lesson` asks for its conductor with `conductorFor`.
 */
export class LessonVoice {
  private ports: ConductorPorts | null = null;
  private readonly lines = new NarrationLines();
  private readonly turns = new Set<string>();
  private readonly lessons = new Map<string, Lesson>();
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

  /** A spoken request was handed to `conversationId`: a lesson written in reply may now be spoken. */
  begin(conversationId: string): Promise<void> {
    this.turns.add(conversationId);
    return Promise.resolve();
  }

  /**
   * The conductor for the lesson under `key`, or null when it is not to be spoken. A lesson already
   * being conducted keeps its conductor whatever has happened to its request since.
   */
  conductorFor(key: string, conversationId: string | null): LessonConductor | null {
    const known = this.lessons.get(key);
    if (known) return known.conductor;
    if (!this.ports || conversationId === null || !this.turns.has(conversationId)) return null;
    const conductor = new LessonConductor(key, this.ports, this.lines);
    conductor.subscribe(() => this.refresh());
    this.lessons.set(key, { conversationId, conductor });
    for (const [oldest, lesson] of this.lessons) {
      if (this.lessons.size <= MAX_LESSONS) break;
      lesson.conductor.stop();
      this.lessons.delete(oldest);
    }
    return conductor;
  }

  /** Resolves when no lesson of `conversationId` is being spoken, so a result can be said. */
  async settled(conversationId: string): Promise<void> {
    await Promise.all(this.inConversation(conversationId).map((lesson) => lesson.conductor.settled()));
  }

  /** The request is over: nothing more will be written, so each lesson winds up once it has been heard. */
  async finish(conversationId: string): Promise<void> {
    this.turns.delete(conversationId);
    this.inConversation(conversationId).forEach((lesson) => lesson.conductor.close());
    await this.settled(conversationId);
  }

  /** Stop every lesson, cutting the voice off when `cutVoice` is set. */
  stopAll(cutVoice = true): void {
    this.turns.clear();
    for (const { conductor } of this.lessons.values()) conductor.stop(cutVoice);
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
      const { current, total } = conductor.getState();
      if (current >= 0 && !conductor.idle) next = { step: current + 1, total };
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
