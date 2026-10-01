import type { ReactNode } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';

export interface MemoryEmptyStateProps {
  icon: IconType;
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
}

export function MemoryEmptyState({ icon, title, description, action, className }: MemoryEmptyStateProps): React.JSX.Element {
  return (
    <div className={`flex min-h-[340px] w-full flex-1 flex-col items-center justify-center rounded-card border border-border bg-card/30 px-6 py-12 text-center shadow-panel ${className ?? ''}`.trim()}>
      <div className="mb-4 flex size-12 items-center justify-center rounded-card border border-border bg-muted text-muted-foreground">
        <Icon icon={icon} size="md" color="inherit" />
      </div>
      <h3 className="text-base font-semibold tracking-tight text-foreground">{title}</h3>
      <p className="mt-2 max-w-sm type-caption leading-relaxed text-muted-foreground">{description}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
