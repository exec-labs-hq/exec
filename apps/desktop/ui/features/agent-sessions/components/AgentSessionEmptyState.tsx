import type { JSX, ReactNode } from 'react';

export interface AgentSessionEmptyStateProps {
  title: string;
  detail?: string;
  children?: ReactNode;
}

/** Presents the compact empty state while the pane retains action ownership. */
export function AgentSessionEmptyState({
  title,
  detail,
  children,
}: AgentSessionEmptyStateProps): JSX.Element {
  return (
    <div className="grid min-h-40 place-items-center px-5 text-center">
      <div>
        <p className="text-[13px] text-foreground">{title}</p>
        {detail && <p className="mt-1 text-[12px] text-muted-foreground">{detail}</p>}
        {children && <div className="mt-2 flex justify-center gap-1">{children}</div>}
      </div>
    </div>
  );
}
