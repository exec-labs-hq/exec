import { useEffect, useMemo, useState } from 'react';
import { Selector } from '@astryxdesign/core/Selector';

import type { LoopSchedule } from '../model/contracts.js';
import { hasWeekday, toggleWeekday, weekdayLabel, weekdayName } from '../model/loop-presentation.js';
import {
  applyFrequency,
  frequencyOf,
  nextOccurrences,
  timezoneOptions,
  type Frequency,
} from '../model/schedule-preview.js';
import { PanelRow } from './LoopSurfaceCards.js';
import { Pill, PillGroup } from './LoopSurfaceControls.js';
import { LoopScheduleCalendar } from './LoopScheduleCalendar.js';
import { LoopTimesControl } from './LoopTimesControl.js';

export function LoopSchedulePicker({
  schedule,
  onChange,
}: {
  schedule: LoopSchedule;
  onChange: (schedule: LoopSchedule) => void;
}): React.JSX.Element {
  const [frequency, chooseFrequency] = useState(() => frequencyOf(schedule.weekdays));
  useEffect(() => chooseFrequency(frequencyOf(schedule.weekdays)), [schedule.weekdays]);
  const upcoming = useMemo(() => nextOccurrences(schedule, 1), [schedule]);
  const zones = useMemo(() => timezoneOptions(schedule.timezone), [schedule.timezone]);
  const setFrequency = (value: Frequency): void => {
    chooseFrequency(value); onChange({ ...schedule, weekdays: applyFrequency(value, schedule.weekdays) });
  };
  const toggle = (index: number): void =>
    onChange({ ...schedule, weekdays: toggleWeekday(schedule.weekdays, index) });

  return (
    <>
      <PanelRow
        label="Repeats"
        control={
          <PillGroup label="How often this Loop repeats" role="radiogroup">
            {(
              [
                ['daily', 'Every day'],
                ['weekdays', 'Weekdays'],
                ['custom', 'Custom'],
              ] as Array<[Frequency, string]>
            ).map(([id, label]) => (
              <Pill
                key={id}
                role="radio"
                label={label}
                selected={frequency === id}
                onSelect={() => setFrequency(id)}
              />
            ))}
          </PillGroup>
        }
      />
      <PanelRow
        label="Days"
        control={
          <div className="flex items-center gap-1">
            {[0, 1, 2, 3, 4, 5, 6].map((index) => {
              const on = hasWeekday(schedule.weekdays, index);
              return (
                <button
                  key={index}
                  type="button"
                  aria-pressed={on}
                  aria-label={weekdayName(index)}
                  title={weekdayName(index)}
                  className={`h-6 w-6 rounded-sm text-[11px] outline-none transition-colors duration-(--duration-fast) focus-visible:ring-1 focus-visible:ring-border-strong ${
                    on
                      ? 'bg-foreground text-background'
                      : 'bg-muted text-muted-foreground interactive-surface hover:text-foreground'
                  }`}
                  onClick={() => toggle(index)}
                >
                  {weekdayLabel(index)}
                </button>
              );
            })}
          </div>
        }
      />
      <PanelRow
        label={schedule.times.length > 1 ? 'Times' : 'Time'}
        control={<LoopTimesControl times={schedule.times} onChange={(times) => onChange({ ...schedule, times })} />}
      />
      <PanelRow
        label="Time zone"
        control={
          <div className="quiet-selector w-[240px]">
            <Selector
              label="Time zone"
              isLabelHidden
              size="sm"
              value={schedule.timezone}
              onChange={(timezone) => onChange({ ...schedule, timezone })}
              options={zones}
            />
          </div>
        }
      />
      <div className="px-3.5 py-2.5">
        <LoopScheduleCalendar schedule={schedule} onToggleWeekday={toggle} />
        <p className="mt-2.5 flex items-baseline gap-2 text-[12px]">
          <span className="text-muted-foreground">Next Run</span>
          <span className="text-foreground">
            {upcoming[0]
              ? upcoming[0].toLocaleString(undefined, {
                  weekday: 'long',
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })
              : 'Choose at least one day.'}
          </span>
        </p>
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          Shown in this computer&apos;s clock. If a time is missed, only the latest one runs.
        </p>
      </div>
    </>
  );
}
