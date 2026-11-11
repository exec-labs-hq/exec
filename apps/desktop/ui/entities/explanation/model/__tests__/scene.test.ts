import { describe, expect, it } from 'vitest';

import type { BoardOp, BoardStep } from '../board.js';
import {
  captionAt, EMPTY_VIEW, settledAt, FADE_MS, HIGHLIGHT_HOLD_MS, isFadedOut, reduceLesson, visibleMarks,
  type LessonView, type Scene, type SurfaceOptions,
} from '../scene.js';

const OVERLAY: SurfaceOptions = { surface: 'overlay', aspect: 1.6, reducedMotion: false };
const STAGE: SurfaceOptions = { ...OVERLAY, surface: 'stage' };

const line = (id: string | undefined, extra: Partial<BoardOp> = {}): BoardOp =>
  ({ op: 'line', from: [0.1, 0.1], to: [0.5, 0.5], ...(id === undefined ? {} : { id }), ...extra }) as BoardOp;

function scene(index: number, ops: BoardOp[], startedAt: number, extra: Partial<BoardStep> = {}): Scene {
  return {
    lessonId: 'L1', title: 'Lines', index, total: 3, startedAt, sayMs: 1000,
    step: { id: `s${index}`, say: `Step ${index}.`, anchor: { type: 'board' }, ops, ...extra },
  };
}

const view = (...scenes: Scene[]): LessonView => scenes.reduce((v, s) => reduceLesson(v, { type: 'scene', scene: s }), EMPTY_VIEW);
const keys = (v: LessonView, now: number, options = OVERLAY) => visibleMarks(v, now, options).map((m) => m.key);

describe('the lesson a surface keeps', () => {
  it('starts a new lesson when the lesson id changes and keeps steps in order', () => {
    const a = view(scene(1, [], 0), scene(0, [], 0));
    expect(a.scenes.map((s) => s.index)).toEqual([0, 1]);
    const next = reduceLesson(a, { type: 'scene', scene: { ...scene(0, [], 9), lessonId: 'L2', title: 'Other' } });
    expect(next.lessonId).toBe('L2');
    expect(next.scenes).toHaveLength(1);
    expect(next.title).toBe('Other');
  });

  it('replaces a step that is sent again instead of duplicating it', () => {
    const a = view(scene(0, [], 0), scene(0, [line('x')], 5));
    expect(a.scenes).toHaveLength(1);
    expect(a.scenes[0]?.startedAt).toBe(5);
  });

  it('fades once and a new scene cancels the fade', () => {
    const a = view(scene(0, [], 0));
    const faded = reduceLesson(a, { type: 'fade', at: 100 });
    expect(reduceLesson(faded, { type: 'fade', at: 200 }).fadingFrom).toBe(100);
    expect(reduceLesson(faded, { type: 'scene', scene: scene(1, [], 300) }).fadingFrom).toBeNull();
    expect(reduceLesson(EMPTY_VIEW, { type: 'fade', at: 1 })).toBe(EMPTY_VIEW);
    expect(reduceLesson(faded, { type: 'reset' })).toBe(EMPTY_VIEW);
  });
});

describe('what is drawn and when', () => {
  it('draws a mark over its duration once its sentence reaches it', () => {
    const v = view(scene(0, [line(undefined, { durMs: 400 })], 1000));
    expect(visibleMarks(v, 999, OVERLAY)).toEqual([]);
    expect(visibleMarks(v, 1200, OVERLAY)[0]?.progress).toBeCloseTo(0.5);
    expect(visibleMarks(v, 1400, OVERLAY)[0]?.progress).toBe(1);
    expect(visibleMarks(v, 5000, OVERLAY)[0]?.progress).toBe(1);
  });

  it('starts marks at an even share of the sentence unless a cue says otherwise', () => {
    const v = view(scene(0, [line('a'), line('b'), line('c', { cue: 0.9 })], 0));
    expect(keys(v, 0)).toEqual(['0:0:0']);
    expect(keys(v, 600)).toEqual(['0:0:0', '0:1:0']);
    expect(keys(v, 900)).toEqual(['0:0:0', '0:1:0', '0:2:0']);
  });

  it('with reduced motion a mark is simply there', () => {
    const v = view(scene(0, [line(undefined, { durMs: 4000 })], 0));
    expect(visibleMarks(v, 1, { ...OVERLAY, reducedMotion: true })[0]?.progress).toBe(1);
  });

  it('the same lesson at the same moment draws identically', () => {
    const v = view(scene(0, [line('a'), { op: 'square_on_segment', from: [0.2, 0.6], to: [0.5, 0.6], side: 'left' }], 0));
    expect(visibleMarks(v, 777, OVERLAY)).toEqual(visibleMarks(v, 777, OVERLAY));
  });

  it('one mark per primitive: a macro that expands to several marks draws them all', () => {
    const v = view(scene(0, [{ op: 'square_on_segment', from: [0.2, 0.6], to: [0.5, 0.6], side: 'left', label: 'area' }], 0));
    expect(visibleMarks(v, 5000, OVERLAY).length).toBeGreaterThan(1);
  });
});

describe('erase, clear and the pointer', () => {
  it('erase removes the mark it names, once it is reached, and nothing else', () => {
    const v = view(scene(0, [line('a'), line('b'), { op: 'erase', target: 'a' }], 0));
    expect(keys(v, 400)).toEqual(['0:0:0', '0:1:0']);
    expect(keys(v, 700)).toEqual(['0:1:0']);
  });

  it('clear removes everything before it, including earlier steps', () => {
    const v = view(scene(0, [line('a')], 0), scene(1, [{ op: 'clear' }, line('b')], 2000));
    expect(keys(v, 1500)).toEqual(['0:0:0']);
    expect(keys(v, 2600)).toEqual(['1:1:0']);
  });

  it('only the newest pointer shows, under one key so it travels instead of jumping', () => {
    const v = view(scene(0, [{ op: 'pointer', at: [0.1, 0.1] }, { op: 'pointer', at: [0.8, 0.8], label: 'here' }], 0));
    const pointers = visibleMarks(v, 5000, OVERLAY).filter((m) => m.primitive.kind === 'pointer');
    expect(pointers).toHaveLength(1);
    expect(pointers[0]?.key).toBe('pointer');
    expect(pointers[0]?.primitive).toMatchObject({ at: [0.8, 0.8], label: 'here' });
  });
});

describe('what leaves, and when', () => {
  it('a highlight holds, then fades by itself', () => {
    const v = view(scene(0, [{ op: 'highlight', rect: [0.1, 0.1, 0.2, 0.2], durMs: 300 }], 0));
    expect(visibleMarks(v, 300 + HIGHLIGHT_HOLD_MS, OVERLAY)[0]?.opacity).toBe(1);
    expect(visibleMarks(v, 300 + HIGHLIGHT_HOLD_MS + FADE_MS / 2, OVERLAY)[0]?.opacity).toBeCloseTo(0.5);
    expect(visibleMarks(v, 300 + HIGHLIGHT_HOLD_MS + FADE_MS, OVERLAY)).toEqual([]);
  });

  it("clear: 'step' marks leave when the next step begins; the default stays", () => {
    const v = view(
      scene(0, [line('a')], 0, { clear: 'step' }),
      scene(1, [line('b')], 3000),
    );
    expect(visibleMarks(v, 2999, OVERLAY).map((m) => m.opacity)).toEqual([1]);
    expect(keys(v, 3000 + FADE_MS + 1).filter((k) => k.startsWith('0:'))).toEqual([]);
    const stays = view(scene(0, [line('a')], 0, { clear: 'keep' }), scene(1, [line('b')], 3000));
    expect(keys(stays, 9000)).toContain('0:0:0');
    const textFades = view(
      scene(0, [{ op: 'text', at: [0.5, 0.5], text: 'Old words' }], 0),
      scene(1, [{ op: 'text', at: [0.5, 0.5], text: 'New words' }], 3000),
    );
    expect(keys(textFades, 3000 + FADE_MS + 1, STAGE)).toEqual(['1:0:0']);
  });

  it('on the overlay everything fades when told to, and then it is empty', () => {
    const v = reduceLesson(view(scene(0, [line('a', { durMs: 100 })], 0, { clear: 'keep' })), { type: 'fade', at: 1000 });
    expect(visibleMarks(v, 1000 + FADE_MS / 2, OVERLAY)[0]?.opacity).toBeCloseTo(0.5);
    expect(visibleMarks(v, 1000 + FADE_MS, OVERLAY)).toEqual([]);
    expect(isFadedOut(v, 1000 + FADE_MS)).toBe(true);
    expect(isFadedOut(v, 1000 + FADE_MS - 1)).toBe(false);
  });

  it('the Stage keeps the Board when the lesson ends, and dims earlier steps', () => {
    const base = view(scene(0, [line('a')], 0), scene(1, [line('b')], 3000));
    const ended = reduceLesson(base, { type: 'fade', at: 6000 });
    const marks = visibleMarks(ended, 9000, STAGE);
    expect(marks.map((m) => m.key)).toEqual(['0:0:0', '1:0:0']);
    expect(marks[0]?.opacity).toBeLessThan(1);
    expect(marks[1]?.opacity).toBe(1);
  });
});

describe('the caption', () => {
  it('is the sentence being spoken, and goes when the surface fades', () => {
    const v = view(scene(0, [], 100), scene(1, [], 2000));
    expect(captionAt(v, 50)).toBeNull();
    expect(captionAt(v, 500)).toBe('Step 0.');
    expect(captionAt(v, 2500)).toBe('Step 1.');
    const faded = reduceLesson(v, { type: 'fade', at: 3000 });
    expect(captionAt(faded, 2999)).toBe('Step 1.');
    expect(captionAt(faded, 3000)).toBeNull();
  });
});

describe('when a surface can stop redrawing', () => {
  it('is after the last thing that could still change: a long mark, a highlight, a fade', () => {
    const v = view(scene(0, [line('a')], 1000), scene(1, [line('b')], 5000));
    expect(settledAt(v)).toBe(5000 + 1000 + 4000 + HIGHLIGHT_HOLD_MS + FADE_MS);
    expect(settledAt(reduceLesson(v, { type: 'fade', at: 99_000 }))).toBe(99_000 + FADE_MS);
    expect(settledAt(EMPTY_VIEW)).toBe(0);
  });
});
