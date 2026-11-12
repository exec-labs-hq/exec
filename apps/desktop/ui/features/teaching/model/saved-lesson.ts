import type { BoardStep } from '../../../entities/explanation/model/board.js';
import type { LessonView, Scene } from '../../../entities/explanation/model/scene.js';
import { estimateSayMs } from './estimate.js';

/** The lesson file of an Explanation artifact. Mirrors `exec_domain::manifests::explanation::BOARD_FILE`. */
export const BOARD_FILE = 'board.json';

/** Nobody is speaking a saved lesson, and its sentence is already on screen: its marks draw at most this long. */
export const SAVED_DRAW_MS = 2_500;

/**
 * A lesson kept as an Explanation artifact (`board.json`), shown again one step at a time.
 * Native validates `board.json` before it becomes a version, so this only refuses text that is not a
 * lesson at all, such as a file being replaced while it was read.
 */
export function parseSavedLesson(text: string): readonly BoardStep[] | null {
  try {
    const value: unknown = JSON.parse(text);
    const steps = typeof value === 'object' && value !== null ? (value as { steps?: unknown }).steps : null;
    return Array.isArray(steps) && steps.length > 0 ? (steps as BoardStep[]) : null;
  } catch {
    return null;
  }
}

/**
 * The lesson at step `index`, as it would be on the Board: earlier steps already drawn, and this one
 * drawing itself from `startedAt`, as it was when spoken but quicker, since it is read, not heard.
 */
export function savedLessonAt(
  lessonId: string,
  title: string,
  steps: readonly BoardStep[],
  index: number,
  startedAt: number,
): LessonView {
  const scenes: Scene[] = steps.slice(0, index + 1).map((step, position) => ({
    lessonId,
    title,
    index: position,
    total: steps.length,
    step,
    startedAt: position < index ? 0 : startedAt,
    sayMs: Math.min(estimateSayMs(step.say), SAVED_DRAW_MS),
  }));
  return { lessonId, title, scenes, fadingFrom: null };
}
