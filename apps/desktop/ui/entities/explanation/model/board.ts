/**
 * The lesson an agent draws while Exec speaks: the TypeScript shape of `board.json`.
 *
 * Native code is the only validator (`exec-domain/src/manifests/explanation_validate.rs`) and
 * the only reader, so these types describe what a renderer receives AFTER validation. Nothing
 * here parses or trusts raw bytes. Coordinates are normalized to the step's anchor, y downward.
 */
export type Point = readonly [x: number, y: number];
/** `[x, y, width, height]`. */
export type Rect = readonly [x: number, y: number, width: number, height: number];

export type Anchor =
  | { readonly type: 'board' }
  | { readonly type: 'frame'; readonly frameId: string };

/** When a step's marks leave the screen: with the next step, with the lesson, or never. */
export type ClearPolicy = 'step' | 'end' | 'keep';
/** Which side of the `from` to `to` direction, as seen on screen. */
export type Side = 'left' | 'right';

interface Timing {
  /** Names the mark so a later `erase` can remove it. */
  readonly id?: string;
  /** Where in the spoken sentence the mark starts, `0..=1`. */
  readonly cue?: number;
  /** How long the mark takes to draw. */
  readonly durMs?: number;
}

export type BoardOp = Timing &
  (
    | { readonly op: 'line' | 'arrow' | 'trace' | 'underline'; readonly from: Point; readonly to: Point }
    | { readonly op: 'polyline' | 'polygon' | 'path'; readonly points: readonly Point[] }
    | { readonly op: 'rect' | 'ellipse' | 'highlight' | 'ring'; readonly rect: Rect }
    | { readonly op: 'text' | 'label'; readonly at: Point; readonly text: string }
    | { readonly op: 'pointer'; readonly at: Point; readonly label?: string }
    | { readonly op: 'erase'; readonly target: string }
    | { readonly op: 'clear' }
    | {
        readonly op: 'square_on_segment';
        readonly from: Point;
        readonly to: Point;
        readonly side: Side;
        readonly label?: string;
      }
    | {
        readonly op: 'angle_arc';
        readonly vertex: Point;
        readonly from: Point;
        readonly to: Point;
        readonly label?: string;
      }
    | { readonly op: 'right_angle'; readonly vertex: Point; readonly from: Point; readonly to: Point }
    | { readonly op: 'brace'; readonly from: Point; readonly to: Point; readonly label?: string }
    | { readonly op: 'dimension'; readonly from: Point; readonly to: Point; readonly label: string }
  );

export interface BoardStep {
  readonly id: string;
  readonly say: string;
  readonly anchor: Anchor;
  readonly ops: readonly BoardOp[];
  /** The click that advances the lesson. Only on a frame anchor. */
  readonly expect?: { readonly click: { readonly rect: Rect } };
  readonly clear?: ClearPolicy;
}

export interface BoardScript {
  readonly schema: 1;
  readonly steps: readonly BoardStep[];
}
