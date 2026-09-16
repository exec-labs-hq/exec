/** Full-width controlled text control for paths, commands, and keys. */
export function SettingsInput({
  id,
  value,
  onChange,
  placeholder,
  type = 'text',
  mono = false,
  autoComplete,
  ariaLabel,
  disabled = false,
  onKeyDown,
  onBlur,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: 'text' | 'password' | 'search';
  mono?: boolean;
  autoComplete?: string;
  ariaLabel?: string;
  disabled?: boolean;
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onBlur?: () => void;
}): React.JSX.Element {
  return (
    <input
      id={id}
      type={type}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      spellCheck={false}
      disabled={disabled}
      {...(onKeyDown ? { onKeyDown } : {})}
      {...(onBlur ? { onBlur } : {})}
      {...(placeholder ? { placeholder } : {})}
      {...(autoComplete ? { autoComplete } : {})}
      {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}
      className={
        'h-7 w-full min-w-0 rounded-sm border border-border bg-card px-2 text-foreground outline-none '
        + 'transition-colors duration-(--duration-fast) placeholder:text-muted-foreground '
        + 'focus:border-border-strong '
        + (mono ? 'type-transcript font-mono' : 'type-caption')
      }
    />
  );
}
