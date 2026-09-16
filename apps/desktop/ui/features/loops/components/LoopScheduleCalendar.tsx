import { useMemo, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { ChevronLeftGlyph, ChevronRightGlyph } from '../../../components/icons/index.js';
import type { LoopSchedule } from '../model/contracts.js';
import { weekdayLabel } from '../model/loop-presentation.js';
import { isSameDay, monthMatrix, occursOn, weekdayIndex } from '../model/schedule-preview.js';

/** A six-week Monday-first projection of the selected recurrence. */
export function LoopScheduleCalendar({
  schedule,
  onToggleWeekday,
}: {
  schedule: LoopSchedule;
  onToggleWeekday: (index: number) => void;
}): React.JSX.Element {
  const today = useMemo(() => new Date(), []);
  const [month, setMonth] = useState(
    () => new Date(today.getFullYear(), today.getMonth(), 1),
  );
  const days = useMemo(() => monthMatrix(month), [month]);
  const shift = (delta: number): void =>
    setMonth(new Date(month.getFullYear(), month.getMonth() + delta, 1));

  return (
    <div className="rounded-card border border-border bg-background p-2.5">
      <div className="mb-2 flex items-center justify-between">
        <p className="text-[12.5px] font-medium text-foreground">
          {month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
        </p>
        <div className="flex items-center gap-0.5">
          <MonthStep label="Previous month" glyph={ChevronLeftGlyph} onSelect={() => shift(-1)} />
          <MonthStep label="Next month" glyph={ChevronRightGlyph} onSelect={() => shift(1)} />
        </div>
      </div>
      <div className="grid grid-cols-7">
        {[0, 1, 2, 3, 4, 5, 6].map((index) => (
          <div
            key={index}
            aria-hidden="true"
            className="pb-1.5 text-center text-[10px] uppercase tracking-[0.06em] text-muted-foreground"
          >
            {weekdayLabel(index)}
          </div>
        ))}
        {days.map((day) => {
          const outside = day.getMonth() !== month.getMonth();
          const expected = occursOn(schedule, day);
          const isToday = isSameDay(day, today);
          const past = day.getTime() < today.getTime() && !isToday;
          return (
            <button
              key={day.toISOString()}
              type="button"
              aria-pressed={expected}
              aria-label={`${day.toLocaleDateString(undefined, {
                weekday: 'long',
                month: 'long',
                day: 'numeric',
              })}${expected ? ', a Run is expected' : ', no Run'}`}
              className={`mx-auto flex h-7 w-7 flex-col items-center justify-center gap-0.5 rounded-sm text-[11px] tabular-nums outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:ring-1 focus-visible:ring-border-strong ${
                expected && !past ? 'text-foreground' : 'text-muted-foreground'
              } ${outside ? 'opacity-40' : ''} ${isToday ? 'bg-accent' : ''}`}
              onClick={() => onToggleWeekday(weekdayIndex(day))}
            >
              <span className="leading-none">{day.getDate()}</span>
              <span
                aria-hidden="true"
                className={`h-[3px] w-[3px] rounded-pill ${
                  expected ? (past ? 'bg-muted-foreground/50' : 'bg-primary') : 'bg-transparent'
                }`}
              />
            </button>
          );
        })}
      </div>
      <p className="mt-2 border-t border-border pt-2 text-[11.5px] text-muted-foreground">
        Highlighted days are when this Loop is expected to run. Select one to turn that weekday on or off.
      </p>
    </div>
  );
}

function MonthStep({
  label,
  glyph,
  onSelect,
}: {
  label: string;
  glyph: typeof ChevronLeftGlyph;
  onSelect: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted"
      onClick={onSelect}
    >
      <Icon icon={glyph} size="xsm" color="inherit" />
    </button>
  );
}
