import type { HarnessModelEffort } from '../../../../packages/core/src/harness-host/protocol.js';
import { modelEffortLabel, nextModelEffort, stepModelEffort } from './model-effort.js';

/** The meter's shortest and tallest bar. Every ladder is drawn between them. */
const MIN_BAR = 4;
const MAX_BAR = 10;

/**
 * Bar heights for a ladder of `count` rungs, weakest first.
 *
 * Computed rather than tabulated because a ladder can be any length: Codex
 * ships four, five, and six-rung models in one catalog and adds rungs between
 * releases. A meter that only knew how to draw five would quietly drop the
 * sixth, which is precisely the bug this replaced.
 */
function barHeight(index: number, count: number): number {
  if (count <= 1) return MAX_BAR;
  return Math.round(MIN_BAR + ((MAX_BAR - MIN_BAR) * index) / (count - 1));
}

/**
 * How hard the selected model thinks, as a signal meter.
 *
 * A menu would be two clicks and a list for a setting that has an obvious
 * order, so this is a single control instead: bars climbing left to right,
 * filled up to the rung in force, with that rung named beside them. A click
 * climbs one rung and wraps at the top, which makes the whole ladder reachable
 * without opening anything - the same gesture as tapping a level indicator, and
 * reversible in as many clicks as it took.
 *
 * The name is not decoration. Bars alone say "four of six", which is a
 * quantity; only the word says what the model will actually do.
 *
 * The meter draws whatever ladder its harness reported and never asks what the
 * rungs mean.
 */
export function ModelEffortSelector({
  efforts,
  effort,
  onEffortChange,
}: {
  efforts: readonly HarnessModelEffort[];
  effort: string | null;
  onEffortChange: (effort: string) => void;
}): React.JSX.Element | null {
  // One rung is not a choice, and no rungs means this model has no dial.
  if (efforts.length < 2 || !effort) return null;

  const index = efforts.findIndex((rung) => rung.id === effort);
  const label = modelEffortLabel(effort);
  // The vendor's own words when it supplies them, so the tooltip explains the
  // setting rather than restating the label already on screen.
  const described = efforts[index]?.description;

  const step = (direction: 1 | -1): void => {
    const next = stepModelEffort(efforts, effort, direction);
    if (next && next !== effort) onEffortChange(next);
  };

  return (
    <button
      type="button"
      // A slider, because an ordered set of values with a current position is
      // one. The bars are decoration; this is what is announced.
      role="slider"
      aria-label="Model effort"
      aria-valuemin={1}
      aria-valuemax={efforts.length}
      aria-valuenow={index + 1}
      aria-valuetext={label}
      title={described ? `Effort: ${label} - ${described}` : `Effort: ${label}`}
      onClick={() => {
        const next = nextModelEffort(efforts, effort);
        if (next) onEffortChange(next);
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowUp' || event.key === 'ArrowRight') {
          event.preventDefault();
          step(1);
          return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') {
          event.preventDefault();
          step(-1);
        }
      }}
      /* The meter and its name are one object: centred on each other, with the
         label's line box collapsed to its text so nothing is centred against
         invisible leading. */
      className="flex h-6 shrink-0 items-center gap-1 rounded-sm px-1.5 text-[11px] leading-none text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
    >
      {/* Nudged half a pixel, because a line of text is not optically centred in
          its own box: the descender space below the baseline has no ink in
          "Extra high", so bars centred on the box would read as sitting low. */}
      <span aria-hidden="true" className="flex h-[10px] -translate-y-[0.5px] items-end gap-[2px]">
        {efforts.map((rung, rungIndex) => {
          const lit = rungIndex <= index;
          return (
            <span
              /* Keyed by the rung *and* the current setting so React remounts
                 the bar on every change, which is what replays the spring. A
                 CSS animation cannot be retriggered on a node that never left. */
              key={`${rung.id}:${effort}`}
              style={{
                height: `${barHeight(rungIndex, efforts.length)}px`,
                // The wave climbs from the base of the meter, and only the bars
                // that are lit take part: a stagger on dim bars would animate
                // nothing anyone can see.
                animationDelay: lit ? `${rungIndex * 26}ms` : '0ms',
              }}
              className={
                'w-[2px] rounded-pill transition-colors duration-(--duration-medium) '
                + (lit ? 'effort-bar-rise bg-foreground' : 'bg-border-strong')
              }
            />
          );
        })}
      </span>
      {/* Replaced rather than edited, so the name crossfades up instead of
          flickering between two words mid-climb. */}
      <span key={effort} className="effort-label-in">{label}</span>
    </button>
  );
}
