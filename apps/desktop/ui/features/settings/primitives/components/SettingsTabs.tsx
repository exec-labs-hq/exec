import { useRef, type KeyboardEvent } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';

export interface SettingsTabOption<Value extends string> {
  value: Value;
  label: string;
  icon: IconType;
}

/**
 * The underlined view switcher the Memory and Library screens use. The page renders the matching
 * `role="tabpanel"` with `id={`${idPrefix}-panel`}` and `aria-labelledby={`${idPrefix}-tab-${value}`}`.
 */
export function SettingsTabs<Value extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  idPrefix,
}: {
  value: Value;
  options: ReadonlyArray<SettingsTabOption<Value>>;
  onChange: (value: Value) => void;
  ariaLabel: string;
  idPrefix: string;
}): React.JSX.Element {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (event: KeyboardEvent, index: number): void => {
    const last = options.length - 1;
    const next = event.key === 'ArrowRight'
      ? (index + 1) % options.length
      : event.key === 'ArrowLeft'
        ? (index + last) % options.length
        : event.key === 'Home' ? 0 : event.key === 'End' ? last : null;
    const option = next === null ? undefined : options[next];
    if (!option) return;
    event.preventDefault();
    onChange(option.value);
    tabRefs.current[next!]?.focus();
  };

  return (
    <div className="w-full overflow-x-auto">
      <div role="tablist" aria-label={ariaLabel} className="flex w-max min-w-full items-center justify-start gap-6 border-b border-border">
        {options.map((option, index) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              ref={(element) => { tabRefs.current[index] = element; }}
              type="button"
              role="tab"
              id={`${idPrefix}-tab-${option.value}`}
              aria-selected={selected}
              aria-controls={`${idPrefix}-panel`}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(option.value)}
              onKeyDown={(event) => handleKeyDown(event, index)}
              className={`-mb-px inline-flex shrink-0 items-center gap-2 border-b-2 px-1 pb-2.5 pt-1 type-caption font-medium outline-none transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-ring ${
                selected ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              <Icon icon={option.icon} size="xsm" color="inherit" />
              <span>{option.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
