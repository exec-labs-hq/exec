import { useState, type CSSProperties } from 'react';
import { GLYPH_GAP, GLYPH_WIDTH, WORDMARK_COLUMNS, WORDMARK_GLYPHS, WORDMARK_ROWS, wordmarkCells } from '../model/execWordmarkGrid.js';
import { dissolveChunks } from '../model/execWordmarkDissolve.js';
import './AnimatedExecWordmark.css';

/** Intro stagger: a left-to-right decode with a little per-pixel jitter. */
const SWEEP_MS_PER_COLUMN = 11;
const JITTER_MS = 14;
const CURSOR_CLIP_ID = 'exec-wordmark-cursor-clip';
/** Pixels overlap by this much so no hairline shows between them mid-motion. */
const BLEED = 0.15;
/** Distance in viewBox units around the cursor that gets pixelated on hover. */
const HOVER_RADIUS = 6.5;

const LETTERS = WORDMARK_GLYPHS.map((_, letter) => ({
  letter,
  hitX: letter * (GLYPH_WIDTH + GLYPH_GAP) - GLYPH_GAP / 2,
  chunks: dissolveChunks(wordmarkCells().filter((cell) => cell.letter === letter)).map((chunk) => ({
    key: chunk.key,
    cx: chunk.cells.reduce((sum, cell) => sum + cell.x + 0.5, 0) / chunk.cells.length,
    cy: chunk.cells.reduce((sum, cell) => sum + cell.y + 0.5, 0) / chunk.cells.length,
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

const ALL_CHUNKS = LETTERS.flatMap((item) => item.chunks);

interface AnimatedExecWordmarkProps {
  className?: string;
}

/**
 * The Exec wordmark drawn pixel by pixel, same footprint as `ExecWordmark`.
 * On mount a block cursor types the word out and the pixels decode in behind
 * it; afterwards a faint wave passes through the letters now and then.
 * Hovering scatters 2x2 pixel chunks in the hovered space; leaving snaps them back.
 */
export function AnimatedExecWordmark({ className = '' }: AnimatedExecWordmarkProps): React.JSX.Element {
  const [scattered, setScattered] = useState<ReadonlySet<string>>(() => new Set());

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const px = ((e.clientX - rect.left) / rect.width) * WORDMARK_COLUMNS;
    const py = ((e.clientY - rect.top) / rect.height) * WORDMARK_ROWS;

    const next = new Set<string>();
    for (const chunk of ALL_CHUNKS) {
      if (Math.hypot(chunk.cx - px, chunk.cy - py) <= HOVER_RADIUS) {
        next.add(chunk.key);
      }
    }

    if (next.size !== scattered.size || [...next].some((key) => !scattered.has(key))) {
      setScattered(next);
    }
  };

  const handlePointerLeave = (): void => {
    if (scattered.size > 0) {
      setScattered(new Set());
    }
  };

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
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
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
              <g
                key={chunk.key}
                className={`exec-wordmark-chunk ${scattered.has(chunk.key) ? 'is-scattered' : ''}`.trim()}
                style={chunk.style}
              >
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
