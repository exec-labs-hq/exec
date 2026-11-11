import type { Point, Rect } from './board.js';

/**
 * What a renderer draws. Every drawing operation, macros included, expands to these, so the
 * overlay, the Stage and the Console pane share one renderer and cannot disagree about a mark.
 */
export type Primitive =
  | {
      readonly kind: 'stroke';
      readonly points: readonly Point[];
      readonly closed?: boolean;
      /** Draw an arrow head at the last point. */
      readonly head?: boolean;
    }
  | { readonly kind: 'ellipse'; readonly rect: Rect }
  /** A soft filled area that fades by itself. */
  | { readonly kind: 'highlight'; readonly rect: Rect }
  | {
      readonly kind: 'text';
      readonly at: Point;
      readonly text: string;
      readonly style: 'text' | 'label';
      /** Render hint set by layout only (never by the board contract): wrap width as a fraction of the surface width. */
      readonly maxWidth?: number;
    }
  | { readonly kind: 'pointer'; readonly at: Point; readonly label?: string };
