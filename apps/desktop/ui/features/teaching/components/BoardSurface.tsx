import type { Point } from '../../../entities/explanation/model/board.js';
import { visibleMarks, type LessonView, type Mark } from '../../../entities/explanation/model/scene.js';
import { layoutTextMarks } from '../../../entities/explanation/model/layout.js';
import { roughen } from '../../../entities/explanation/model/rough.js';
import { useElementSize } from '../runtime/useElementSize.js';

/** Arrow head length as a fraction of the surface height. */
const HEAD = 0.03;
const HEAD_SPREAD = 0.45;
/** Segments in a hand-drawn ellipse. */
const ELLIPSE_POINTS = 24;

interface Px {
  readonly width: number;
  readonly height: number;
}

const toPx = (p: Point, size: Px): readonly [number, number] => [p[0] * size.width, p[1] * size.height];
const path = (points: readonly Point[], size: Px, closed = false): string =>
  points.map((p, i) => `${i === 0 ? 'M' : 'L'}${toPx(p, size).map((v) => v.toFixed(1)).join(' ')}`).join(' ') + (closed ? ' Z' : '');

/** The two short strokes of an arrow head at the end of the last segment. */
function head(points: readonly Point[], size: Px): string | null {
  const to = points.at(-1);
  const from = points.at(-2);
  if (!to || !from) return null;
  const [x1, y1] = toPx(from, size);
  const [x2, y2] = toPx(to, size);
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const length = HEAD * size.height;
  const arm = (side: 1 | -1): string => {
    const a = angle + Math.PI + side * HEAD_SPREAD;
    return `M${x2.toFixed(1)} ${y2.toFixed(1)} L${(x2 + Math.cos(a) * length).toFixed(1)} ${(y2 + Math.sin(a) * length).toFixed(1)}`;
  };
  return `${arm(1)} ${arm(-1)}`;
}

const pen = {
  fill: 'none',
  strokeWidth: 'var(--stroke-width-annotation)',
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;

/** One mark that is drawn with the pen: it grows along its path as `progress` rises. */
function Stroke({ mark, size, aspect }: { mark: Mark; size: Px; aspect: number }): React.JSX.Element | null {
  const { primitive } = mark;
  if (primitive.kind === 'stroke') {
    const rough = roughen(primitive.points, mark.seed, aspect);
    const arrow = primitive.head ? head(primitive.points, size) : null;
    return (
      <g style={{ opacity: mark.opacity }}>
        <path
          d={path(rough, size, primitive.closed)}
          pathLength={1}
          strokeDasharray={1}
          strokeDashoffset={1 - mark.progress}
          className="stroke-annotation-stroke"
          style={pen}
        />
        {arrow === null ? null : (
          <path d={arrow} className="stroke-annotation-stroke" style={{ ...pen, opacity: mark.progress >= 1 ? 1 : 0 }} />
        )}
      </g>
    );
  }
  if (primitive.kind === 'ellipse') {
    // Drawn as a closed outline of many short segments, so it wobbles like every other stroke.
    const [x, y, w, h] = primitive.rect;
    const outline: Point[] = Array.from({ length: ELLIPSE_POINTS + 1 }, (_, i) => {
      const angle = (i / ELLIPSE_POINTS) * Math.PI * 2 - Math.PI / 2;
      return [x + w / 2 + (Math.cos(angle) * w) / 2, y + h / 2 + (Math.sin(angle) * h) / 2];
    });
    return (
      <path
        d={path(roughen(outline, mark.seed, aspect), size)}
        pathLength={1}
        strokeDasharray={1}
        strokeDashoffset={1 - mark.progress}
        className="stroke-annotation-stroke fill-annotation-glow"
        style={{ ...pen, fill: undefined, fillOpacity: mark.progress * 0.45, opacity: mark.opacity }}
      />
    );
  }
  if (primitive.kind === 'highlight') {
    const [x, y] = toPx([primitive.rect[0], primitive.rect[1]], size);
    return (
      <rect
        x={x}
        y={y}
        width={primitive.rect[2] * size.width}
        height={primitive.rect[3] * size.height}
        className="fill-annotation-glow"
        style={{ opacity: mark.opacity * mark.progress }}
      />
    );
  }
  return null;
}

/** Words and the pointer are real text and sit above the strokes, positioned by fraction. */
function Words({ mark, onScreen }: { mark: Mark; onScreen: boolean }): React.JSX.Element | null {
  const { primitive } = mark;
  if (primitive.kind === 'text') {
    const chip = primitive.style === 'label';
    return (
      <span
        className={
          chip
            ? 'absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-compact-control bg-annotation-chip px-1.5 py-0.5 text-xs font-medium text-annotation-chip-foreground'
            : onScreen
              // Over someone's own windows there is no telling what is behind the words, so they get a card.
              ? 'absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-compact-control bg-annotation-caption px-2 py-0.5 text-base text-overlay-foreground'
              : 'absolute -translate-x-1/2 -translate-y-1/2 max-w-xs text-balance text-center leading-snug font-board board-stage-text text-board-ink'
        }
        style={{ left: `${primitive.at[0] * 100}%`, top: `${primitive.at[1] * 100}%`, ...(primitive.maxWidth === undefined ? {} : { width: 'max-content', maxWidth: `${primitive.maxWidth * 100}%`, whiteSpace: 'normal', textAlign: 'center', overflowWrap: 'anywhere' }), opacity: mark.opacity * mark.progress }}
      >
        {primitive.text}
      </span>
    );
  }
  if (primitive.kind === 'pointer') {
    return (
      <div
        className="absolute left-0 top-0 transition-transform duration-(--duration-travel) ease-(--motion-ease-standard) motion-reduce:transition-none"
        style={{ transform: `translate(${primitive.at[0] * 100}cqw, ${primitive.at[1] * 100}cqh)`, opacity: mark.opacity }}
      >
        <svg width="20" height="20" viewBox="0 0 20 20" className="-translate-x-0.5 -translate-y-0.5 drop-shadow-sm" aria-hidden="true">
          <path d="M3 2 L3 15 L6.5 11.5 L9 17 L11.5 16 L9 10.5 L14 10.5 Z" className="fill-annotation-chip stroke-annotation-chip-foreground" strokeWidth="1" />
        </svg>
        {primitive.label === undefined ? null : (
          <span className="ml-4 mt-0.5 inline-block whitespace-nowrap rounded-compact-control bg-annotation-chip px-1.5 py-0.5 text-xs font-medium text-annotation-chip-foreground">
            {primitive.label}
          </span>
        )}
      </div>
    );
  }
  return null;
}

export interface BoardSurfaceProps {
  view: LessonView;
  /** Epoch milliseconds to draw. Marks depend on nothing else, so the same time draws the same picture. */
  now: number;
  surface: 'overlay' | 'board';
  reducedMotion: boolean;
}

/**
 * Draws a lesson over whatever is behind it: strokes in one SVG, words and the pointer as text.
 * The overlay and a saved lesson's tab both use it, so a lesson looks the same on the screen and on the Board.
 */
export function BoardSurface({ view, now, surface, reducedMotion }: BoardSurfaceProps): React.JSX.Element {
  const [ref, size] = useElementSize<HTMLDivElement>();
  const aspect = size.height > 0 ? size.width / size.height : 1;
  const marks = layoutTextMarks(visibleMarks(view, now, { surface, aspect, reducedMotion }), size, surface === 'overlay');
  return (
    <div ref={ref} className="@container relative size-full overflow-hidden" data-testid="board-surface">
      <svg className="absolute inset-0 size-full" width={size.width} height={size.height} aria-hidden="true">
        {marks.map((mark) => <Stroke key={mark.key} mark={mark} size={size} aspect={aspect} />)}
      </svg>
      {marks.map((mark) => <Words key={mark.key} mark={mark} onScreen={surface === 'overlay'} />)}
    </div>
  );
}
