/**
 * Choosing when a Loop runs.
 *
 * A schedule is a pattern, not a date, so this is deliberately not a date
 * picker. The month grid is there to show the pattern the person has actually
 * described - which days in September this Loop would fire on - because the
 * word "Daily" is a claim and a marked calendar is evidence.
 *
 * Three rules shape it:
 *
 *   1. No control here can emit a value the store would reject. The time is
 *      chosen from a list, the zone is chosen from a list, and the day mask is
 *      a set of toggles. Free text could produce `9am` or `Asia/Kolkatta`, and
 *      the person would only find out on save.
 *   2. The next occurrence is stated continuously. It is the strongest
 *      validation this form has: it is how somebody discovers they meant 01:00
 *      in their own timezone rather than somebody else's.
 *   3. It is a preview and never an authority. The computer that owns the Loop
 *      resolves the real occurrences, including the local times that do not
 *      exist on a clock-change day.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@astryxdesign/core/Icon";
import { Selector } from "@astryxdesign/core/Selector";
import {
  ChevronDownGlyph,
  ChevronLeftGlyph,
  ChevronRightGlyph,
} from "../../shared/icons.js";
import type { LoopSchedule } from "../../shared/loop-types.js";
import { AnchoredPopover, PanelRow, Pill, PillGroup } from "./loop-surfaces.js";
import { hasWeekday, toggleWeekday, weekdayLabel, weekdayName } from "./loop-ui.js";
import {
  applyFrequency,
  formatLocalTime,
  frequencyOf,
  isSameDay,
  monthMatrix,
  nextOccurrences,
  occursOn,
  parseLocalTime,
  timezoneOptions,
  weekdayIndex,
  type Frequency,
} from "./schedule-preview.js";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
/** Five-minute steps. A Loop is bounded work on a schedule; a person who needs
 *  it at 09:07 needs a different feature, and offering sixty rows to everybody
 *  else to serve that case is the wrong trade. */
const MINUTES = Array.from({ length: 12 }, (_, index) => index * 5);

export function SchedulePicker({
  schedule,
  onChange,
}: {
  schedule: LoopSchedule;
  onChange: (schedule: LoopSchedule) => void;
}): React.JSX.Element {
  const frequency = frequencyOf(schedule.weekdays);
  const upcoming = useMemo(() => nextOccurrences(schedule, 1), [schedule]);
  const zones = useMemo(timezoneOptions, []);

  const setFrequency = (value: Frequency): void =>
    onChange({ ...schedule, weekdays: applyFrequency(value, schedule.weekdays) });

  return (
    <>
      <PanelRow
        label="Repeats"
        control={
          <PillGroup label="How often this Loop repeats" role="radiogroup">
            {(
              [
                ["daily", "Every day"],
                ["weekdays", "Weekdays"],
                ["custom", "Custom"],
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
                      ? "bg-foreground text-background"
                      : "bg-muted text-muted-foreground hover:text-foreground"
                  }`}
                  onClick={() =>
                    onChange({
                      ...schedule,
                      weekdays: toggleWeekday(schedule.weekdays, index),
                    })
                  }
                >
                  {weekdayLabel(index)}
                </button>
              );
            })}
          </div>
        }
      />

      <PanelRow
        label="Time"
        control={
          <TimeControl
            value={schedule.localTime}
            onChange={(localTime) => onChange({ ...schedule, localTime })}
          />
        }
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
        <SchedulePreview schedule={schedule} onToggleWeekday={(index) =>
          onChange({ ...schedule, weekdays: toggleWeekday(schedule.weekdays, index) })
        } />
        <p className="mt-2.5 flex items-baseline gap-2 text-[12px]">
          <span className="text-muted-foreground">Next Run</span>
          <span className="text-foreground">
            {upcoming[0]
              ? upcoming[0].toLocaleString(undefined, {
                  weekday: "long",
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })
              : "Choose at least one day."}
          </span>
        </p>
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          Shown in this computer&apos;s clock. If a time is missed, only the latest one
          runs.
        </p>
      </div>
    </>
  );
}

/**
 * The month this schedule fires in, and the way to change it.
 *
 * Clicking a day toggles that weekday rather than selecting the date, because
 * a Loop has no single date to select. Marked days say "expected"; nothing here
 * claims a Run happened.
 */
function SchedulePreview({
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
          {month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}
        </p>
        <div className="flex items-center gap-0.5">
          <MonthStep label="Previous month" glyph="previous" onSelect={() => shift(-1)} />
          <MonthStep label="Next month" glyph="next" onSelect={() => shift(1)} />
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
                weekday: "long",
                month: "long",
                day: "numeric",
              })}${expected ? ", a Run is expected" : ", no Run"}`}
              // Marked with a dot rather than a filled cell. On a daily
              // schedule a filled cell paints the whole month solid, which
              // says nothing; a row of dots still reads as a pattern.
              className={`mx-auto flex h-7 w-7 flex-col items-center justify-center gap-0.5 rounded-sm text-[11px] tabular-nums outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:ring-1 focus-visible:ring-border-strong ${
                expected && !past ? "text-foreground" : "text-muted-foreground"
              } ${outside ? "opacity-40" : ""} ${
                isToday ? "bg-accent" : ""
              }`}
              onClick={() => onToggleWeekday(weekdayIndex(day))}
            >
              <span className="leading-none">{day.getDate()}</span>
              <span
                aria-hidden="true"
                className={`h-[3px] w-[3px] rounded-pill ${
                  expected
                    ? past
                      ? "bg-muted-foreground/50"
                      : "bg-primary"
                    : "bg-transparent"
                }`}
              />
            </button>
          );
        })}
      </div>

      <p className="mt-2 border-t border-border pt-2 text-[11.5px] text-muted-foreground">
        Highlighted days are when this Loop is expected to run. Select one to turn
        that weekday on or off.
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
  glyph: "previous" | "next";
  onSelect: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-label={label}
      className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted"
      onClick={onSelect}
    >
      <Icon
        icon={glyph === "previous" ? ChevronLeftGlyph : ChevronRightGlyph}
        size="xsm"
        color="inherit"
      />
    </button>
  );
}

/**
 * The time, as two columns of choices.
 *
 * A text field here could hold `9:00`, `0900`, or `nine`, and every one of them
 * is a save that fails. Two scroll-snapped columns cannot produce any of them,
 * and they are faster to operate than typing four digits.
 */
function TimeControl({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const parts = parseLocalTime(value) ?? { hours: 9, minutes: 0 };

  const commit = (hours: number, minutes: number): void =>
    onChange(formatLocalTime(hours, minutes));

  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Time, currently ${value}`}
        className="flex h-7 items-center gap-2 rounded-sm border border-border bg-background px-2.5 text-[11.5px] tabular-nums text-foreground outline-none transition-colors duration-(--duration-fast) hover:border-border-strong focus-visible:border-border-strong"
        onClick={() => setOpen((current) => !current)}
      >
        <span>{formatLocalTime(parts.hours, parts.minutes)}</span>
        <span className="text-muted-foreground">
          <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
        </span>
      </button>

      <AnchoredPopover
        open={open}
        anchor={anchor}
        label="Choose a time"
        width={188}
        onClose={() => setOpen(false)}
      >
        <div className="flex h-[196px]">
          <TimeColumn
            label="Hour"
            values={HOURS}
            selected={parts.hours}
            onSelect={(hours) => commit(hours, parts.minutes)}
          />
          <div className="w-px bg-border" />
          <TimeColumn
            label="Minute"
            values={MINUTES}
            selected={parts.minutes}
            onSelect={(minutes) => commit(parts.hours, minutes)}
          />
        </div>
        <div className="flex items-center justify-between border-t border-border px-2.5 py-1.5">
          <span className="text-[11.5px] text-muted-foreground">
            24-hour
          </span>
          <button
            type="button"
            className="rounded-sm px-1.5 py-0.5 text-[11.5px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted"
            onClick={() => setOpen(false)}
          >
            Done
          </button>
        </div>
      </AnchoredPopover>
    </>
  );
}

const ROW_HEIGHT = 28;

function TimeColumn({
  label,
  values,
  selected,
  onSelect,
}: {
  label: string;
  values: number[];
  selected: number;
  onSelect: (value: number) => void;
}): React.JSX.Element {
  const column = useRef<HTMLDivElement>(null);

  // Open onto the current value rather than at midnight. The column scrolls
  // itself rather than calling scrollIntoView, which would also scroll the form
  // behind the popover.
  useEffect(() => {
    const node = column.current;
    if (!node) return;
    const index = values.indexOf(selected);
    if (index < 0) return;
    node.scrollTop = Math.max(
      0,
      index * ROW_HEIGHT - node.clientHeight / 2 + ROW_HEIGHT / 2,
    );
    // Only on mount: re-running on selection would fight a person scrolling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={column}
      className="flex-1 overflow-y-auto p-1"
      role="listbox"
      aria-label={label}
    >
      {values.map((entry) => {
        const isSelected = entry === selected;
        return (
          <button
            key={entry}
            type="button"
            role="option"
            aria-selected={isSelected}
            className={`flex h-7 w-full items-center justify-center rounded-sm text-[12.5px] tabular-nums outline-none transition-colors duration-(--duration-fast) focus-visible:bg-muted ${
              isSelected
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
            onClick={() => onSelect(entry)}
          >
            {String(entry).padStart(2, "0")}
          </button>
        );
      })}
    </div>
  );
}
