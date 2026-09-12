/**
 * The shared vocabulary every settings section is built from.
 *
 * Before this module each section invented its own header, button, row, and
 * status pill, so the same control looked different depending on which tab you
 * opened. Settings is dense, repetitive, and read rather than explored, so it
 * gets one row grammar: a label and an optional sentence on the left, a control
 * on the right, separated by hairlines rather than boxed in cards.
 *
 * These components are deliberately presentational. They import no IPC, no
 * routing, and no domain model, so restyling a settings surface can never change
 * what a command does.
 */
import { Icon } from '@astryxdesign/core/Icon';
import type { IconType } from '@astryxdesign/core/Icon';
import { LoadingIndicator } from '../../shared/LoadingIndicator.js';

/** Visual weight of an action, not its semantics. */
export type SettingsButtonVariant = 'secondary' | 'primary' | 'quiet' | 'danger';

// 28px: tall enough to be a comfortable target, and the same height as
// `SettingsInput` so an inline editor row lines up on both edges.
const BUTTON_BASE =
  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-sm px-2.5 type-button transition-colors '
  + 'duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring '
  + 'disabled:cursor-not-allowed disabled:text-muted-foreground';

const BUTTON_VARIANT: Readonly<Record<SettingsButtonVariant, string>> = {
  secondary: 'border border-border text-foreground hover:bg-muted',
  // A disabled accent fill still reads as the page's call to action, so an
  // unavailable primary drops to the same quiet surface as any other dead control.
  primary: 'bg-primary text-primary-foreground hover:opacity-90 disabled:bg-muted',
  quiet: 'text-muted-foreground hover:bg-muted hover:text-foreground',
  danger: 'border border-border text-danger hover:bg-muted',
};

/**
 * One settings action.
 *
 * A settings page is mostly verbs, so the button stays compact and its label
 * carries the meaning. `busyLabel` exists because every one of these actions is
 * an async command whose pending state the user must see.
 */
export function SettingsButton({
  label,
  onClick,
  variant = 'secondary',
  disabled = false,
  busy = false,
  busyLabel,
  icon,
  ariaLabel,
}: {
  label: string;
  onClick: () => void;
  variant?: SettingsButtonVariant;
  disabled?: boolean;
  busy?: boolean;
  busyLabel?: string;
  icon?: IconType;
  ariaLabel?: string;
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}
      className={`${BUTTON_BASE} ${BUTTON_VARIANT[variant]}`}
    >
      {icon && <Icon icon={icon} size="xsm" color="inherit" />}
      {busy ? (
        <LoadingIndicator
          label={busyLabel ?? label}
          shade="inherit"
          labelClassName="truncate"
        />
      ) : label}
    </button>
  );
}

/** Full-width text control. Paths, commands, and keys are monospace on purpose. */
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
  /** For inputs that commit on a key, such as the argument-chip editor. */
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

/** Tone of a read-only state, mapped to the semantic colour tokens. */
export type SettingsStatusTone = 'success' | 'attention' | 'neutral' | 'danger';

const STATUS_TONE: Readonly<Record<SettingsStatusTone, string>> = {
  success: 'bg-success/12 text-success border border-success/20 dark:bg-success/20 dark:border-success/30 dark:text-success',
  attention: 'bg-act/12 text-act border border-act/20 dark:bg-act/20 dark:border-act/30 dark:text-act',
  neutral: 'bg-muted/70 text-muted-foreground border border-border/50 dark:bg-muted/40 dark:border-border/40',
  danger: 'bg-danger/12 text-danger border border-danger/20 dark:bg-danger/20 dark:border-danger/30 dark:text-danger',
};

/** A short, non-interactive state. Never a verb: verbs are buttons. */
export function SettingsStatus({
  label,
  tone,
  icon,
}: {
  label: string;
  tone: SettingsStatusTone;
  icon?: IconType;
}): React.JSX.Element {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-pill px-2.5 py-0.5 type-hint font-medium normal-case tracking-normal select-none transition-colors ${STATUS_TONE[tone]}`}
    >
      {icon && <Icon icon={icon} size="xsm" color="inherit" />}
      {label}
    </span>
  );
}

/**
 * The top of a settings pane: what this section is, in one line.
 *
 * The icon tile is what makes the pane identifiable at a glance when the rail is
 * the only other landmark on screen.
 */
export function SettingsHeader({
  id,
  title,
  description,
  icon,
  leading,
  actions,
}: {
  id?: string;
  title: string;
  description: string;
  icon?: IconType;
  /** An arbitrary badge, for surfaces whose mark is not an Astryx glyph. */
  leading?: React.ReactNode;
  actions?: React.ReactNode;
}): React.JSX.Element {
  return (
    <header className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 items-start gap-2.5">
        {(icon || leading) && (
          <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-sm bg-muted text-icon-secondary">
            {icon ? <Icon icon={icon} size="sm" color="inherit" /> : leading}
          </span>
        )}
        <div className="min-w-0">
          <h1 {...(id ? { id } : {})} className="type-display text-foreground">{title}</h1>
          <p className="mt-1 max-w-[560px] type-caption text-muted-foreground">{description}</p>
        </div>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </header>
  );
}

/**
 * A labelled band of rows.
 *
 * `note` is for provenance, such as which agent owns the settings below, which
 * is information the user needs but should never mistake for a control.
 */
export function SettingsGroup({
  title,
  note,
  children,
  labelledBy,
  action,
}: {
  title?: string;
  note?: string;
  children: React.ReactNode;
  labelledBy?: string;
  /** One compact action aligned to the section title, such as "Add". */
  action?: React.ReactNode;
}): React.JSX.Element {
  // A label reference is only announced when the element it points at exists, so
  // an unlabelled group stays an unlabelled section rather than a broken one.
  const labelId = title && labelledBy ? labelledBy : undefined;
  return (
    <section className="mt-6" {...(labelId ? { 'aria-labelledby': labelId } : {})}>
      {(title || note || action) && (
        <div className="mb-2 flex items-baseline justify-between gap-3 px-1">
          {title && <h2 {...(labelId ? { id: labelId } : {})} className="type-hint normal-case tracking-normal text-muted-foreground">{title}</h2>}
          {note && <span className="type-hint normal-case tracking-normal text-muted-foreground">{note}</span>}
          {action && <span className="shrink-0">{action}</span>}
        </div>
      )}
      <div className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
        {children}
      </div>
    </section>
  );
}

/**
 * One setting: what it is on the left, how to change it on the right.
 *
 * `children` renders under the row, which is where an inline editor belongs so
 * the control that opened it stays visible above.
 */
export function SettingsRow({
  title,
  description,
  hint,
  control,
  leading,
  children,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  hint?: React.ReactNode;
  control?: React.ReactNode;
  /** A mark that identifies the row's subject, such as an account avatar. */
  leading?: React.ReactNode;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="px-3.5 py-3">
      <div className="flex items-start justify-between gap-4">
        {leading && <span className="mt-0.5 shrink-0">{leading}</span>}
        <div className="min-w-0 flex-1">
          <p className="type-caption font-medium text-foreground">{title}</p>
          {/* Capped for readability: a settings sentence set to the full pane
              width is a paragraph the eye has to track across. */}
          {description && <p className="mt-0.5 max-w-[560px] type-hint normal-case tracking-normal text-muted-foreground">{description}</p>}
          {hint && <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">{hint}</p>}
        </div>
        {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
      </div>
      {children && <div className="mt-2.5">{children}</div>}
    </div>
  );
}

/** A stacked field, for values too long to sit beside their label. */
export function SettingsField({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="px-3.5 py-3">
      <label htmlFor={id} className="type-caption font-medium text-foreground">{label}</label>
      {hint && <p className="mt-0.5 type-hint normal-case tracking-normal text-muted-foreground">{hint}</p>}
      <div className="mt-1.5">{children}</div>
    </div>
  );
}

/**
 * A small set of mutually exclusive choices.
 *
 * Two or three options read better as one segmented control than as a select:
 * the alternatives stay visible, and the current state needs no second glance.
 */
export function SettingsSegmented<Value extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: Value;
  options: ReadonlyArray<{ value: Value; label: string }>;
  onChange: (value: Value) => void;
  ariaLabel: string;
}): React.JSX.Element {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="flex h-7 shrink-0 items-center gap-0.5 rounded-sm bg-muted p-0.5">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.value)}
            className={
              'h-6 rounded-sm px-2 type-button transition-colors duration-(--duration-fast) '
              + 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring '
              // The raised surface alone marks the selection. A drop shadow on a
              // 24px chip blurs past the track edge and reads as a smudge.
              + (active ? 'bg-card text-foreground' : 'text-muted-foreground hover:text-foreground')
            }
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Nothing to configure yet, said in words rather than an empty band. */
export function SettingsEmpty({
  title,
  description,
}: {
  title: string;
  description: string;
}): React.JSX.Element {
  return (
    <div className="px-3.5 py-4">
      <p className="type-caption font-medium text-foreground">{title}</p>
      <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">{description}</p>
    </div>
  );
}

/** A failure the user can act on. Always announced, never only coloured. */
export function SettingsError({ message }: { message: string }): React.JSX.Element {
  return (
    <p role="alert" className="mt-3 type-caption text-danger">{message}</p>
  );
}

/** Short read-only facts, such as what Exec supports for one agent. */
export function SettingsTokenList({ items }: { items: readonly string[] }): React.JSX.Element {
  return (
    <div className="flex flex-wrap gap-1 px-3.5 py-3">
      {items.map((item) => (
        <span key={item} className="rounded-pill bg-muted px-1.5 py-0.5 type-hint normal-case tracking-normal text-muted-foreground">
          {item}
        </span>
      ))}
    </div>
  );
}
