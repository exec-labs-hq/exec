import type { ReactNode } from 'react';

/** Shared dock chrome for a status row or a focused decision. */
export function ComposerStatusPanel({ children, layout = 'docked', role = 'status', label }: {
  children: ReactNode;
  layout?: 'home' | 'docked' | 'inline';
  role?: 'status' | 'group';
  label?: string;
}) {
  return <div
    className={'-mb-px flex self-stretch items-center gap-3 rounded-t-card border border-b-0 border-border-strong bg-card px-3 py-1.5 '
      + (layout === 'home' ? 'mx-4' : layout === 'docked' ? 'mx-3' : '')}
    role={role} aria-label={label} aria-live={role === 'status' ? 'polite' : undefined}
  >{children}</div>;
}
