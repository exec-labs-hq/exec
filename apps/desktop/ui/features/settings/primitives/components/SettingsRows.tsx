import { ErrorNotice, type ErrorNoticeAction } from '../../../../components/ErrorNotice.js';

/** One setting: explanatory copy on the left and its control on the right. */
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
  leading?: React.ReactNode;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="px-3.5 py-3">
      <div className="flex items-start justify-between gap-4">
        {leading && <span className="mt-0.5 shrink-0">{leading}</span>}
        <div className="min-w-0 flex-1">
          <p className="type-caption font-medium text-foreground">{title}</p>
          {description && <p className="mt-0.5 max-w-[560px] type-hint normal-case tracking-normal text-muted-foreground">{description}</p>}
          {hint && <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">{hint}</p>}
        </div>
        {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
      </div>
      {children && <div className="mt-2.5">{children}</div>}
    </div>
  );
}

/** A stacked field for a value too long to fit inline. */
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
export function SettingsError({ message, title = 'Settings need attention', action, onDismiss }: {
  message: string;
  title?: string;
  action?: ErrorNoticeAction;
  onDismiss?: () => void;
}): React.JSX.Element {
  return <ErrorNotice title={title} description={message} action={action} onDismiss={onDismiss} className="mt-3" />;
}
