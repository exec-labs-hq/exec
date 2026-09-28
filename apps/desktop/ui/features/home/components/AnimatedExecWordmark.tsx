import type { CSSProperties } from 'react';
import { GLYPH_GAP, GLYPH_WIDTH, WORDMARK_COLUMNS, WORDMARK_GLYPHS, WORDMARK_ROWS, wordmarkCells } from '../model/execWordmarkGrid.js';
import { dissolveChunks } from '../model/execWordmarkDissolve.js';
import './AnimatedExecWordmark.css';

/** Intro stagger: a left-to-right decode with a little per-pixel jitter. */
const SWEEP_MS_PER_COLUMN = 11;
const JITTER_MS = 14;
const CURSOR_CLIP_ID = 'exec-wordmark-cursor-clip';
/** Pixels overlap by this much so no hairline shows between them mid-motion. */
const BLEED = 0.15;

const LETTERS = WORDMARK_GLYPHS.map((_, letter) => ({
  letter,
  // Hover target spans the glyph plus half of each neighbouring gap, so the
  // letter stays hovered while its own pixels fly out from under the cursor.
  hitX: letter * (GLYPH_WIDTH + GLYPH_GAP) - GLYPH_GAP / 2,
  chunks: dissolveChunks(wordmarkCells().filter((cell) => cell.letter === letter)).map((chunk) => ({
    key: chunk.key,
    style: {
      '--fly-x': `${chunk.dx}px`,
      '--fly-y': `${chunk.dy}px`,
      '--dissolve-delay': `${chunk.dissolveDelay}ms`,
      '--return-delay': `${chunk.returnDelay}ms`,
    } as CSSProperties,
    cells: chunk.cells.map((cell) => ({
      key: `${cell.x}:${cell.y}`,
      x: cell.x,
      y: cell.y,
      style: {
        '--cell-delay': `${cell.x * SWEEP_MS_PER_COLUMN + cell.jitter * JITTER_MS}ms`,
        '--wave-delay': `${(cell.x + cell.y) * 18}ms`,
      } as CSSProperties,
    })),
  })),
}));

interface AnimatedExecWordmarkProps {
  className?: string;
}

/**
 * The Exec wordmark drawn pixel by pixel, same footprint as `ExecWordmark`.
 * On mount a block cursor types the word out and the pixels decode in behind
 * it; afterwards a faint wave passes through the letters now and then.
 * Hovering a letter bursts it into flying 2x2 chunks; leaving snaps it back.
 */
export function AnimatedExecWordmark({ className = '' }: AnimatedExecWordmarkProps): React.JSX.Element {
  return (
    <div className={`relative flex h-7 w-20 items-center justify-center ${className}`.trim()}>
      <svg
        className="exec-wordmark text-foreground"
        role="img"
        aria-label="Exec"
        width={73}
        height={17.6}
        viewBox={`0 0 ${WORDMARK_COLUMNS} ${WORDMARK_ROWS}`}
        overflow="visible"
        shapeRendering="crispEdges"
      >
        <defs>
          <clipPath id={CURSOR_CLIP_ID}>
            <rect x={0} y={0} width={WORDMARK_COLUMNS} height={WORDMARK_ROWS} />
          </clipPath>
        </defs>
        {LETTERS.map(({ letter, hitX, chunks }) => (
          <g key={letter} className="exec-wordmark-letter" fill="currentColor">
            <rect className="exec-wordmark-hit" x={hitX} y={0} width={GLYPH_WIDTH + GLYPH_GAP} height={WORDMARK_ROWS} fill="none" />
            {chunks.map((chunk) => (
              <g key={chunk.key} className="exec-wordmark-chunk" style={chunk.style}>
                {chunk.cells.map(({ key, x, y, style }) => (
                  <rect key={key} className="exec-wordmark-cell" x={x - BLEED} y={y - BLEED} width={1 + 2 * BLEED} height={1 + 2 * BLEED} style={style} />
                ))}
              </g>
            ))}
          </g>
        ))}
        <g clipPath={`url(#${CURSOR_CLIP_ID})`}>
          <rect className="exec-wordmark-cursor" x={0} y={0} width={3} height={WORDMARK_ROWS} fill="currentColor" />
        </g>
      </svg>
    </div>
  );
}
