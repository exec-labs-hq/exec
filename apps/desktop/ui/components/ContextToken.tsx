import { Icon, type IconType } from '@astryxdesign/core/Icon';

interface ContextTokenProps {
  label: string;
  icon?: IconType;
  kind: string;
}

/** A compact, non-interactive label for context such as a repository or branch. */
export function ContextToken({ label, icon, kind }: ContextTokenProps): React.JSX.Element {
  return (
    <span aria-label={`${kind}: ${label}`} title={`${kind}: ${label}`} className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-pill border border-border bg-background/60 px-2 py-1 type-micro text-muted-foreground">
      {icon && <Icon icon={icon} size="xsm" color="inherit" />}
      <span className="truncate">{label}</span>
    </span>
  );
}
