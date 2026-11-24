import { BotAvatar } from '../../../components/BotAvatar.js';
import {
  BOT_COLOR_IDS,
  BOT_COLOR_LABELS,
  BOT_SHAPE_IDS,
  BOT_SHAPE_LABELS,
  appearanceLook,
  composeAppearanceId,
  type PersonalAppearanceId,
} from '../../../entities/harness/model/personal-appearance.js';

interface Props {
  /** The preset being previewed; legacy IDs resolve to the shape and color they draw. */
  value: PersonalAppearanceId;
  disabled?: boolean;
  onChange: (preset: PersonalAppearanceId) => void;
}

const ring = 'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:opacity-50';

/** Radio-group arrow keys: roving tabindex, wrapping, focus follows the selection. */
function onArrowKeys<T>(event: React.KeyboardEvent<HTMLElement>, items: readonly T[], index: number, select: (item: T) => void): void {
  const offset = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
    : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
  if (!offset || event.altKey || event.metaKey || event.ctrlKey) return;
  event.preventDefault();
  const next = (index + offset + items.length) % items.length;
  select(items[next]!);
  event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
}

/** Shell shape and color are independent choices; every shape previews in the chosen color. */
export function BotAppearancePicker({ value, disabled = false, onChange }: Props): React.JSX.Element {
  const { shape, color } = appearanceLook(value);
  return (
    <div className="flex flex-col gap-3">
      <div role="radiogroup" aria-label="Bot shape" className="grid grid-cols-6 gap-1 rounded-card border border-border bg-muted/30 p-1.5">
        {BOT_SHAPE_IDS.map((id, index) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={shape === id}
            aria-label={BOT_SHAPE_LABELS[id]}
            tabIndex={shape === id ? 0 : -1}
            disabled={disabled}
            onClick={() => { if (shape !== id) onChange(composeAppearanceId(id, color)); }}
            onKeyDown={event => onArrowKeys(event, BOT_SHAPE_IDS, index, next => onChange(composeAppearanceId(next, color)))}
            className={`flex h-12 min-w-0 items-center justify-center rounded-sm ${ring} ${shape === id ? 'bg-accent' : 'interactive-surface'}`}
          >
            <BotAvatar preset={composeAppearanceId(id, color)} size="lg" />
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label="Bot color" className="flex items-center justify-between px-1">
        {BOT_COLOR_IDS.map((id, index) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={color === id}
            aria-label={BOT_COLOR_LABELS[id]}
            tabIndex={color === id ? 0 : -1}
            disabled={disabled}
            onClick={() => { if (color !== id) onChange(composeAppearanceId(shape, id)); }}
            onKeyDown={event => onArrowKeys(event, BOT_COLOR_IDS, index, next => onChange(composeAppearanceId(shape, next)))}
            className={`flex size-6 items-center justify-center rounded-full border-2 ${ring} ${color === id ? 'border-foreground' : 'border-transparent'}`}
          >
            <span aria-hidden className="size-4 rounded-full" style={{ backgroundColor: `var(--bot-${id})` }} />
          </button>
        ))}
      </div>
    </div>
  );
}
