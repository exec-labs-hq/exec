import { Icon } from '@astryxdesign/core/Icon';
import { useRef } from 'react';
import { CheckGlyph } from '../../../../components/icons/index.js';
import { THEMES, type ThemeId } from '../../../../components/theme/themes.js';

/** A small drawing of the window in one theme: frame with a selected and a hovered row, page, card. */
function ThemePreview({ id, light }: { id: ThemeId; light: boolean }): React.JSX.Element {
  return (
    <div
      data-palette-preview={id}
      data-theme={light ? 'light' : undefined}
      aria-hidden="true"
      className="flex h-[68px] overflow-hidden rounded-sm border border-border bg-background"
    >
      <div className="flex w-[36%] flex-col gap-1 border-r border-border bg-sidebar p-1.5">
        <span className="h-2 rounded-compact-control bg-accent" />
        <span className="h-2 rounded-compact-control bg-(--interaction-wash)" />
        <span className="h-2 w-3/4 rounded-compact-control bg-muted" />
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-2">
        <span className="h-1.5 w-1/2 rounded-full bg-foreground" />
        <span className="h-1.5 w-3/4 rounded-full bg-muted-foreground" />
        <span className="mt-auto flex justify-end rounded-compact-control border border-border bg-card p-1">
          <span className="h-2 w-5 rounded-compact-control bg-primary" />
        </span>
      </div>
    </div>
  );
}

/** Every theme as a preview tile; one is chosen. Arrow keys move the choice, as in any radio group. */
export function ThemePicker({ value, onChange }: { value: ThemeId; onChange: (theme: ThemeId) => void }): React.JSX.Element {
  const tiles = useRef<Array<HTMLButtonElement | null>>([]);
  const move = (event: React.KeyboardEvent, index: number): void => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (index + step + THEMES.length) % THEMES.length;
    const theme = THEMES[next];
    if (theme) onChange(theme.id);
    tiles.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="Theme" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {THEMES.map((theme, index) => {
        const chosen = theme.id === value;
        return (
          <button
            key={theme.id}
            ref={(element) => { tiles.current[index] = element; }}
            type="button"
            role="radio"
            aria-checked={chosen}
            tabIndex={chosen ? 0 : -1}
            onClick={() => onChange(theme.id)}
            onKeyDown={(event) => move(event, index)}
            className={`flex cursor-pointer flex-col gap-2 rounded-card border p-2 text-left outline-none transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-ring ${
              chosen ? 'border-primary/60 bg-primary/[0.07]' : 'border-border bg-card/40 hover:border-border-strong'
            }`}
          >
            <ThemePreview id={theme.id} light={theme.mode === 'light'} />
            <span className="flex items-center justify-between gap-2 px-0.5">
              <span className="truncate type-caption font-medium text-foreground">{theme.label}</span>
              {chosen && <span className="flex text-primary"><Icon icon={CheckGlyph} size="xsm" color="inherit" /></span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
