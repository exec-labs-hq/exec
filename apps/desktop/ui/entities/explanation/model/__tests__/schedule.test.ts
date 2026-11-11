import { describe, expect, test } from 'vitest';
import type { BoardOp, BoardStep } from '../board.js';
import { scheduleStep } from '../schedule.js';

const line = (extra: Partial<BoardOp> = {}): BoardOp => ({ op: 'line', from: [0.1, 0.1], to: [0.5, 0.5], ...extra }) as BoardOp;
const step = (ops: BoardOp[]): BoardStep => ({ id: 's1', say: 'Hello.', anchor: { type: 'board' }, ops });

describe('scheduleStep', () => {
  test('spreads marks evenly over the sentence when no cue is given', () => {
    const scheduled = scheduleStep(step([line(), line(), line(), line()]), 4000);
    expect(scheduled.map((s) => s.startMs)).toEqual([0, 1000, 2000, 3000]);
  });

  test('uses a mark cue as a fraction of the sentence', () => {
    const _first = scheduleStep(step([line({ cue: 0.5 }), line({ cue: 0.9 })]), 2000);
    const first = _first[0]!;
    const second = _first[1]!;
    expect(first.startMs).toBe(1000);
    expect(second.startMs).toBe(1800);
  });

  test('never starts a mark before the one written ahead of it', () => {
    const scheduled = scheduleStep(step([line({ id: 'a', cue: 0.8 }), { op: 'erase', target: 'a', cue: 0.1 }]), 1000);
    expect(scheduled[0]!.startMs).toBe(800);
    expect(scheduled[1]!.startMs).toBe(800);
  });

  test('a mark keeps its own duration; control marks take none', () => {
    const scheduled = scheduleStep(step([line({ durMs: 1234 }), line(), { op: 'erase', target: 'x' }]), 1000);
    expect(scheduled.map((s) => s.durMs)).toEqual([1234, 500, 0]);
  });

  test('defaults depend on what is drawn', () => {
    const ops: BoardOp[] = [
      { op: 'label', at: [0.5, 0.5], text: 'A' },
      { op: 'pointer', at: [0.5, 0.5] },
      { op: 'square_on_segment', from: [0.2, 0.6], to: [0.5, 0.6], side: 'left' },
    ];
    expect(scheduleStep(step(ops), 0).map((s) => s.durMs)).toEqual([250, 450, 700]);
  });

  test('a step with no marks, or a zero or negative duration, is harmless', () => {
    expect(scheduleStep(step([]), 3000)).toEqual([]);
    expect(scheduleStep(step([line(), line()]), -5).map((s) => s.startMs)).toEqual([0, 0]);
  });
});
