import type { SubPlanStatus } from '../public.js';

function subPlanTone(status: SubPlanStatus): string {
  switch (status) {
    case 'done': return 'text-success';
    case 'in_progress': return 'text-primary';
    case 'blocked': return 'text-danger';
    default: return 'text-muted-foreground';
  }
}

/** Compact task mark shared by the Plan Canvas and inspector checklist. */
export function SubPlanStatusGlyph({
  status,
  align = 'text',
}: {
  status: SubPlanStatus;
  align?: 'text' | 'center';
}): React.JSX.Element {
  const common = {
    viewBox: '0 0 14 14',
    width: 13,
    height: 13,
    fill: 'none' as const,
    'aria-hidden': true,
    focusable: 'false' as const,
    className: `${align === 'text' ? 'mt-[1px] ' : ''}shrink-0 ${subPlanTone(status)}`,
  };
  switch (status) {
    case 'done': return <svg {...common}><circle cx="7" cy="7" r="5.75" fill="currentColor" /><path d="M4.6 7.15 6.3 8.8l3.1-3.4" stroke="var(--background)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
    case 'in_progress': return <svg {...common}><circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" opacity="0.6" /><path d="M7 3.25A3.75 3.75 0 0 1 7 10.75Z" fill="currentColor" /></svg>;
    case 'blocked': return <svg {...common}><circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" /><path d="M4.6 7h4.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>;
    default: return <svg {...common}><circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" opacity="0.75" /></svg>;
  }
}
