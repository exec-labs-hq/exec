import type { BoardStep } from './board.js';
import { expandOp, isControl } from './macros.js';
import type { Primitive } from './primitives.js';
import { scheduleStep } from './schedule.js';

/**
 * What is on a surface at a given moment: the pure heart of the overlay and the Console
 * pane. A surface only keeps the scenes it was sent and asks `visibleMarks` what to draw now, so
 * every surface shows the same lesson the same way and a replay is identical.
 */

/** One step to draw. Mirrors the shell's scene event. */
export interface Scene {
  readonly lessonId: string;
  readonly title: string | null;
  readonly index: number;
  readonly total: number;
  readonly step: BoardStep;
  /** Epoch milliseconds when the sentence became audible. */
  readonly startedAt: number;
  readonly sayMs: number;
}

export interface LessonView {
  readonly lessonId: string | null;
  readonly title: string | null;
  readonly scenes: readonly Scene[];
  /** Epoch milliseconds when everything was told to fade, or `null` while the lesson is live. */
  readonly fadingFrom: number | null;
}

export type LessonAction =
  | { readonly type: 'scene'; readonly scene: Scene }
  | { readonly type: 'fade'; readonly at: number }
  | { readonly type: 'reset' };

export const EMPTY_VIEW: LessonView = { lessonId: null, title: null, scenes: [], fadingFrom: null };

/** How long a mark takes to fade out. */
export const FADE_MS = 600;
/** A highlight stays this long once drawn, then fades by itself. */
export const HIGHLIGHT_HOLD_MS = 2000;
/** Marks from earlier steps are drawn at this strength on a surface that keeps them. */
const DIM_OPACITY = 0.55;

export function reduceLesson(view: LessonView, action: LessonAction): LessonView {
  switch (action.type) {
    case 'reset':
      return EMPTY_VIEW;
    case 'fade':
      return view.lessonId === null || view.fadingFrom !== null ? view : { ...view, fadingFrom: action.at };
    case 'scene': {
      const { scene } = action;
      if (scene.lessonId !== view.lessonId) {
        return { lessonId: scene.lessonId, title: scene.title, scenes: [scene], fadingFrom: null };
      }
      const others = view.scenes.filter((s) => s.index !== scene.index);
      const scenes = [...others, scene].sort((a, b) => a.index - b.index);
      return { ...view, title: view.title ?? scene.title, scenes, fadingFrom: null };
    }
  }
}

export interface Mark {
  /** Stable across frames, so a mark that moves (the pointer) can travel instead of jumping. */
  readonly key: string;
  readonly primitive: Primitive;
  /** How much of the mark is drawn, `0..=1`. */
  readonly progress: number;
  readonly opacity: number;
  /** Makes the hand-drawn wobble the same on every run. */
  readonly seed: string;
}

export interface SurfaceOptions {
  readonly surface: 'overlay' | 'board';
  /** Width over height of the drawing area, for macros that need real proportions. */
  readonly aspect: number;
  readonly reducedMotion: boolean;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

interface Placed {
  readonly mark: Mark;
  readonly scene: Scene;
  /** The op's own id, for `erase`. */
  readonly opId: string | undefined;
  /** When it finished drawing, for highlights. */
  readonly doneAt: number;
}

/**
 * The marks to draw at `now`, oldest first.
 *
 * A mark appears when its sentence reaches its cue and draws over its duration. `erase` removes the
 * mark it names and `clear` removes everything before it. `clear: 'step'` fades a step's marks when
 * the next step begins; on the overlay everything fades when the lesson ends. A surface that keeps
 * the lesson (a saved lesson's tab) dims earlier steps instead of leaving them as bright as the current one.
 */
export function visibleMarks(view: LessonView, now: number, options: SurfaceOptions): readonly Mark[] {
  let placed: Placed[] = [];
  let pointer: Placed | null = null;
  view.scenes.forEach((scene) => {
    const schedule = scheduleStep(scene.step, scene.sayMs);
    schedule.forEach((scheduled, opIndex) => {
      const t = now - scene.startedAt - scheduled.startMs;
      if (t < 0) return;
      if (scheduled.op.op === 'clear') {
        placed = [];
        pointer = null;
        return;
      }
      if (scheduled.op.op === 'erase') {
        const { target } = scheduled.op;
        placed = placed.filter((p) => p.opId !== target);
        if (pointer?.opId === target) pointer = null;
        return;
      }
      if (isControl(scheduled.op)) return;
      const progress = options.reducedMotion || scheduled.durMs === 0 ? 1 : clamp01(t / scheduled.durMs);
      expandOp(scheduled.op, options.aspect).forEach((primitive, primitiveIndex) => {
        const key = `${scene.index}:${opIndex}:${primitiveIndex}`;
        const entry: Placed = {
          mark: { key, primitive, progress, opacity: 1, seed: key },
          scene,
          opId: scheduled.op.id,
          doneAt: scene.startedAt + scheduled.startMs + scheduled.durMs,
        };
        if (primitive.kind === 'pointer') {
          pointer = { ...entry, mark: { ...entry.mark, key: 'pointer' } };
        } else {
          placed.push(entry);
        }
      });
    });
  });
  const all = pointer === null ? placed : [...placed, pointer];
  return all
    .map((entry) => ({ ...entry.mark, opacity: opacityOf(entry, view, now, options) }))
    .filter((mark) => mark.opacity > 0);
}

function opacityOf(entry: Placed, view: LessonView, now: number, options: SurfaceOptions): number {
  const { mark, scene } = entry;
  let opacity = 1;
  const fade = (from: number): void => {
    opacity = Math.min(opacity, 1 - clamp01((now - from) / FADE_MS));
  };
  if (mark.primitive.kind === 'highlight') fade(entry.doneAt + HIGHLIGHT_HOLD_MS);
  if (scene.step.clear === 'step' || (mark.primitive.kind === 'text' && scene.step.clear !== 'keep')) {
    const next = view.scenes.find((s) => s.index > scene.index);
    if (next && now >= next.startedAt) fade(next.startedAt);
  }
  if (options.surface === 'overlay' && view.fadingFrom !== null) fade(view.fadingFrom);
  if (options.surface === 'board') {
    const current = view.scenes.at(-1);
    if (current && scene.index < current.index && now >= current.startedAt) opacity = Math.min(opacity, DIM_OPACITY);
  }
  return opacity;
}

/** The sentence being spoken now: the latest scene that has begun, until the surface fades. */
export function captionAt(view: LessonView, now: number): string | null {
  if (view.fadingFrom !== null && now >= view.fadingFrom) return null;
  const current = [...view.scenes].reverse().find((scene) => now >= scene.startedAt);
  return current?.step.say ?? null;
}

/** True once everything on an overlay has faded, so its window can be left empty. */
export function isFadedOut(view: LessonView, now: number): boolean {
  return view.fadingFrom !== null && now >= view.fadingFrom + FADE_MS;
}

/** The longest a single mark can take to draw. */
const MAX_DRAW_MS = 4000;

/**
 * The moment after which nothing on the surface can still change by itself, so a surface can stop
 * redrawing. `Infinity` is never returned: a lesson that has begun always has an end.
 */
export function settledAt(view: LessonView): number {
  const lastScene = view.scenes.reduce((end, s) => Math.max(end, s.startedAt + s.sayMs + MAX_DRAW_MS + HIGHLIGHT_HOLD_MS + FADE_MS), 0);
  const fadeEnd = view.fadingFrom === null ? 0 : view.fadingFrom + FADE_MS;
  return Math.max(lastScene, fadeEnd);
}
