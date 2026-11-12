const HEIGHTS = ['h-1', 'h-1.5', 'h-2', 'h-2.5', 'h-3'] as const;
/** The bars a model with no effort levels still shows, all unlit, so every model trigger reads as the same meter. */
const IDLE_BARS = 3;

/**
 * Signal bars for the selected rung of an effort ladder: the bars lit grow with the effort.
 * A model with no ladder (`count` 0) shows the same meter with every bar unlit.
 */
export function EffortGlyph({ count, index }: { count: number; index: number }): React.JSX.Element {
  const bars = count === 0 ? IDLE_BARS : Math.min(Math.max(count, 2), HEIGHTS.length);
  const lit = count === 0 ? 0 : Math.max(1, Math.ceil(((index + 1) / count) * bars));
  const boxHeight = HEIGHTS[bars - 1] ?? 'h-3';
  return (
    <span aria-hidden="true" data-lit={lit} data-bars={bars} className={`flex ${boxHeight} w-3.5 shrink-0 items-end justify-center gap-px text-foreground`}>
      {HEIGHTS.slice(0, bars).map((height, bar) => (
        <span key={height} className={`w-0.5 rounded-sm bg-current ${height} ${bar < lit ? '' : 'opacity-30'}`} />
      ))}
    </span>
  );
}
