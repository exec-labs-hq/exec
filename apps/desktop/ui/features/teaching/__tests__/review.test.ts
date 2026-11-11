import { describe, expect, it } from 'vitest';

import { EMPTY_VIEW, reduceLesson, type LessonView, type Scene } from '../../../entities/explanation/model/scene.js';
import { shownIndex, step, viewAt } from '../model/review.js';

const scene = (index: number): Scene => ({
  lessonId: 'L', title: null, index, total: 3, startedAt: index * 1000, sayMs: 500,
  step: { id: `s${index}`, say: `s${index}`, anchor: { type: 'board' }, ops: [] },
});
const lesson = (n: number): LessonView =>
  Array.from({ length: n }, (_, i) => scene(i)).reduce((v, s) => reduceLesson(v, { type: 'scene', scene: s }), EMPTY_VIEW);

describe('stepping through a lesson on the Stage', () => {
  it('follows the latest step until the person goes back', () => {
    const v = lesson(4);
    expect(shownIndex(v, null)).toBe(3);
    expect(step(v, null, -1)).toBe(2);
    expect(step(v, 2, -1)).toBe(1);
    expect(step(v, 0, -1)).toBe(0);
  });

  it('stepping forward to the end follows the lesson again, so new steps appear by themselves', () => {
    const v = lesson(4);
    expect(step(v, 1, 1)).toBe(2);
    expect(step(v, 2, 1)).toBeNull();
    expect(step(v, null, 1)).toBeNull();
  });

  it('an empty lesson has nothing to step to, and a stale review is kept inside the lesson', () => {
    expect(shownIndex(EMPTY_VIEW, null)).toBeNull();
    expect(step(EMPTY_VIEW, null, -1)).toBeNull();
    expect(shownIndex(lesson(2), 9)).toBe(1);
    expect(shownIndex(lesson(2), -4)).toBe(0);
  });

  it('going back shows that step finished, without the steps after it', () => {
    const v = lesson(4);
    const at = viewAt(v, 1);
    expect(at.view.scenes.map((s) => s.index)).toEqual([0, 1]);
    expect(at.now).toBe(1000 + 500 + 4000);
    expect(viewAt(EMPTY_VIEW, 0).now).toBe(0);
  });
});
