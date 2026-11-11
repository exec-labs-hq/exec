import type { LessonView } from '../../../entities/explanation/model/scene.js';

/**
 * Which step the person is looking at on the Stage. `null` follows the lesson as it plays; a number
 * is a step they went back to, which stays put until they come back to the end.
 */
export type Review = number | null;

/** The step shown: the one under review, or the latest that has begun. */
export function shownIndex(view: LessonView, review: Review): number | null {
  const last = view.scenes.at(-1)?.index ?? null;
  if (last === null) return null;
  return review === null ? last : Math.min(Math.max(review, view.scenes[0]?.index ?? 0), last);
}

/** One step back or forward from what is shown. Stepping forward past the last step follows the lesson again. */
export function step(view: LessonView, review: Review, direction: -1 | 1): Review {
  const shown = shownIndex(view, review);
  const last = view.scenes.at(-1)?.index ?? null;
  if (shown === null || last === null) return null;
  const first = view.scenes[0]?.index ?? 0;
  const next = shown + direction;
  if (next >= last) return null;
  return Math.max(first, next);
}

/**
 * The lesson as it looked at the end of step `index`: later steps left out, and a time after which
 * all of that step's marks have finished drawing, so going back shows a complete picture.
 */
export function viewAt(view: LessonView, index: number): { view: LessonView; now: number } {
  const scenes = view.scenes.filter((scene) => scene.index <= index);
  const last = scenes.at(-1);
  // Long enough for the longest mark to finish, short enough that a highlight has not yet faded.
  return { view: { ...view, scenes, fadingFrom: null }, now: last === undefined ? 0 : last.startedAt + last.sayMs + 4000 };
}
