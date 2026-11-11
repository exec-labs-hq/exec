import type { BoardOp, BoardStep } from './board.js';
import { isControl } from './macros.js';

/** How long a mark takes to draw when the lesson does not say. */
const DEFAULT_MS: Readonly<Record<string, number>> = {
  text: 250,
  label: 250,
  highlight: 300,
  pointer: 450,
  ring: 450,
  ellipse: 450,
  square_on_segment: 700,
  angle_arc: 500,
  right_angle: 300,
  brace: 600,
  dimension: 500,
};
const DEFAULT_STROKE_MS = 500;

export interface ScheduledOp {
  readonly op: BoardOp;
  /** When it starts, from the moment its sentence becomes audible. */
  readonly startMs: number;
  readonly durMs: number;
}

/**
 * When each mark of a step starts and how long it takes, for a sentence that is spoken over
 * `sayMs`. A mark without a `cue` starts at an even share of the sentence, so a step with
 * four marks draws one at 0, 25, 50 and 75 percent.
 *
 * Marks keep the order they were written in: a start is never earlier than the one before.
 * An `erase` therefore cannot run before the mark it removes, whatever cues say.
 */
export function scheduleStep(step: BoardStep, sayMs: number): readonly ScheduledOp[] {
  const total = Math.max(0, sayMs);
  const count = step.ops.length;
  let previous = 0;
  return step.ops.map((op, index) => {
    const cue = op.cue ?? index / count;
    const startMs = Math.max(previous, Math.round(cue * total));
    previous = startMs;
    const durMs = isControl(op) ? 0 : (op.durMs ?? DEFAULT_MS[op.op] ?? DEFAULT_STROKE_MS);
    return { op, startMs, durMs };
  });
}
