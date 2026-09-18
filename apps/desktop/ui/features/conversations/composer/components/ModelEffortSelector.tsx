import type { HarnessModelEffort } from '../../../../../../../packages/core/src/harness-host/protocol.js';

import { modelEffortLabel, nextModelEffort, stepModelEffort } from '../model/model-effort.js';

const MIN_BAR = 4;
const MAX_BAR = 10;

function barHeight(index: number, count: number): number {
  if (count <= 1) return MAX_BAR;
  return Math.round(MIN_BAR + ((MAX_BAR - MIN_BAR) * index) / (count - 1));
}

/** Model effort is a compact ordered slider, not a second menu. */
export function ModelEffortSelector({
  efforts,
  effort,
  onEffortChange,
  ariaLabel = 'Model effort',
}: {
  efforts: readonly HarnessModelEffort[];
  effort: string | null;
  onEffortChange: (effort: string) => void;
  ariaLabel?: string;
}): React.JSX.Element | null {
  if (efforts.length < 2 || !effort) return null;

  const index = efforts.findIndex((rung) => rung.id === effort);
  const label = modelEffortLabel(effort);
  const described = efforts[index]?.description;
  const step = (direction: 1 | -1): void => {
    const next = stepModelEffort(efforts, effort, direction);
    if (next && next !== effort) onEffortChange(next);
  };

  return (
    <button
      type="button"
      role="slider"
      aria-label={ariaLabel}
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
      className="flex h-6 shrink-0 items-center gap-1 rounded-sm px-1.5 text-[11px] leading-none text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
    >
      <span aria-hidden="true" className="flex h-[10px] -translate-y-[0.5px] items-end gap-[2px]">
        {efforts.map((rung, rungIndex) => {
          const lit = rungIndex <= index;
          return (
            <span
              key={`${rung.id}:${effort}`}
              style={{
                height: `${barHeight(rungIndex, efforts.length)}px`,
                animationDelay: lit ? `${rungIndex * 26}ms` : '0ms',
              }}
              className={'w-[2px] rounded-pill transition-colors duration-(--duration-medium) ' + (lit ? 'effort-bar-rise bg-foreground' : 'bg-border-strong')}
            />
          );
        })}
      </span>
      <span key={effort} className="effort-label-in">{label}</span>
    </button>
  );
}
