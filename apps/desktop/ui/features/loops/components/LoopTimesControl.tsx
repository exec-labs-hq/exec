import { MAX_TIMES_PER_DAY } from '../model/contracts.js';
import { addTime, removeTime, replaceTime } from '../model/schedule-times.js';
import { LoopTimeControl } from './LoopTimeControl.js';

const BUTTON =
  'h-7 rounded-sm px-2 text-[11.5px] text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted disabled:opacity-40';

/** Up to six times a day, kept earliest first. */
export function LoopTimesControl({
  times,
  onChange,
}: {
  times: string[];
  onChange: (times: string[]) => void;
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      {times.map((time, index) => (
        <div key={time} className="flex items-center gap-0.5">
          <LoopTimeControl value={time} onChange={(value) => onChange(replaceTime(times, index, value))} />
          {times.length > 1 ? (
            <button
              type="button"
              aria-label={`Remove ${time}`}
              className={BUTTON}
              onClick={() => onChange(removeTime(times, index))}
            >
              Remove
            </button>
          ) : null}
        </div>
      ))}
      <button
        type="button"
        className={BUTTON}
        disabled={times.length >= MAX_TIMES_PER_DAY}
        onClick={() => onChange(addTime(times))}
      >
        Add time
      </button>
    </div>
  );
}
