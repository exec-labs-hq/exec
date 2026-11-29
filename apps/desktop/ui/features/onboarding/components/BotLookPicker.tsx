import type { KeyboardEvent } from 'react';

import { BotAvatar } from '../../../components/BotAvatar.js';
import {
  BOT_COLOR_IDS, BOT_COLOR_LABELS, BOT_SHAPE_IDS, BOT_SHAPE_LABELS, appearanceLook, composeAppearanceId,
  type PersonalAppearanceId,
} from '../../../entities/harness/model/personal-appearance.js';

const ring = 'outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

function stepRadioIndex(key: string, index: number, count: number): number | null {
  if (key === 'ArrowRight' || key === 'ArrowDown') return (index + 1) % count;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

function moveRadio<T extends string>(
  event: KeyboardEvent<HTMLButtonElement>,
  index: number,
  ids: readonly T[],
  disabled: boolean | undefined,
  select: (id: T) => void,
): void {
  const nextIndex = stepRadioIndex(event.key, index, ids.length);
  if (nextIndex === null) return;
  event.preventDefault();
  if (disabled) return;
  const nextId = ids[nextIndex];
  if (nextIndex !== index && nextId !== undefined) select(nextId);
  event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIndex]?.focus();
}

/**
 * Shape and color for a new bot, small enough to sit in a side column.
 * The full picker in bot settings is larger; the choice made here is the same preset either way.
 */
export function BotLookPicker({ value, disabled, onChange }: {
  value: PersonalAppearanceId;
  disabled?: boolean;
  onChange: (preset: PersonalAppearanceId) => void;
}): React.JSX.Element {
  const { shape, color } = appearanceLook(value);
  return (
    <div className="flex flex-col gap-2.5">
      <div role="radiogroup" aria-label="Bot shape" className="grid grid-cols-9 gap-0.5">
        {BOT_SHAPE_IDS.map((id, index) => (
          <button
            key={id}
            type="button"
            role="radio"
            tabIndex={shape === id ? 0 : -1}
            aria-checked={shape === id}
            aria-label={BOT_SHAPE_LABELS[id]}
            disabled={disabled}
            onClick={() => onChange(composeAppearanceId(id, color))}
            onKeyDown={(event) =>
              moveRadio(event, index, BOT_SHAPE_IDS, disabled, (nextShape) => onChange(composeAppearanceId(nextShape, color)))
            }
            className={`flex aspect-square items-center justify-center rounded-sm ${ring} ${shape === id ? 'bg-accent' : 'interactive-surface'}`}
          >
            <BotAvatar preset={composeAppearanceId(id, color)} size="xs" lively={false} />
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label="Bot color" className="flex items-center justify-between">
        {BOT_COLOR_IDS.map((id, index) => (
          <button
            key={id}
            type="button"
            role="radio"
            tabIndex={color === id ? 0 : -1}
            aria-checked={color === id}
            aria-label={BOT_COLOR_LABELS[id]}
            disabled={disabled}
            onClick={() => onChange(composeAppearanceId(shape, id))}
            onKeyDown={(event) =>
              moveRadio(event, index, BOT_COLOR_IDS, disabled, (nextColor) => onChange(composeAppearanceId(shape, nextColor)))
            }
            className={`flex size-5 items-center justify-center rounded-full border ${ring} ${color === id ? 'border-foreground' : 'border-transparent interactive-surface'}`}
          >
            <span aria-hidden="true" className="size-3 rounded-full" style={{ backgroundColor: `var(--bot-${id})` }} />
          </button>
        ))}
      </div>
    </div>
  );
}
