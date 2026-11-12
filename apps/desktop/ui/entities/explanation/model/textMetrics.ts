import type { LayoutSize } from './layout.js';

/** Metrics of the classes `BoardSurface` gives Board text and label chips. */
export interface Metrics {
  readonly glyph: number;
  readonly line: number;
  readonly padX: number;
  readonly padY: number;
  readonly style: 'text' | 'label';
}

export function metricsFor(style: 'text' | 'label', size: LayoutSize): Metrics {
  if (style === 'label') return { glyph: 7, line: 16, padX: 12, padY: 4, style };
  // .board-stage-text: clamp(16px, 2.75cqw, 20px) with leading-snug (1.375); glyphs are about half an em.
  const font = Math.max(16, Math.min(20, size.width * 0.0275));
  return { glyph: font * 0.5, line: font * 1.375, padX: 0, padY: 0, style };
}

export interface Measured {
  readonly lines: number;
  /** Width the box takes: the one-line width, or the full limit once it wraps. */
  readonly width: number;
  readonly height: number;
}

/** Greedy word wrap at an outer width limit (padding included). Over-estimates rather than under. */
export function measure(text: string, m: Metrics, limit: number): Measured {
  const inner = Math.max(m.glyph, limit - m.padX);
  let lines = 1;
  let used = 0;
  let oneLine = 0;
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const wordW = word.length * m.glyph;
    oneLine += (oneLine === 0 ? 0 : m.glyph) + wordW;
    const next = used === 0 ? wordW : used + m.glyph + wordW;
    if (next <= inner || used === 0) used = next;
    else {
      lines += 1;
      used = wordW;
    }
    if (used > inner) {
      lines += Math.ceil(used / inner) - 1;
      used = inner;
    }
  }
  return { lines, width: lines > 1 ? limit : Math.min(limit, oneLine + m.padX), height: lines * m.line + m.padY };
}
