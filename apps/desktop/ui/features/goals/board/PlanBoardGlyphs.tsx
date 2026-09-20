import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { PlanPriority, PlanStatus } from '../model/contracts.js';
import type { PlanDisplayStatus } from '../model/status.js';
import { AgentMarkGlyph, HumanMarkGlyph } from '../../../components/icons/index.js';
import type { PlanProgress } from './model/card-data.js';

export function planStatusTone(status: PlanDisplayStatus): string {
  switch (status) {
    case 'blocked': return 'text-danger';
    case 'in_progress': return 'text-act';
    case 'review':
    case 'done': return 'text-success';
    default: return 'text-muted-foreground';
  }
}

export function PlanStatusGlyph({
  status,
  className = '',
}: {
  status: PlanStatus | 'draft';
  className?: string;
}): React.JSX.Element {
  const displayStatus: PlanDisplayStatus = status === 'backlog' || status === 'planning' ? 'in_progress' : status;
  const common = {
    viewBox: '0 0 14 14', width: 14, height: 14, fill: 'none' as const,
    'aria-hidden': true, focusable: 'false' as const,
    className: `shrink-0 ${planStatusTone(displayStatus)} ${className}`.trim(),
  };
  switch (displayStatus) {
    case 'draft': return <svg {...common}><circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" opacity="0.55" /></svg>;
    case 'in_progress': return <svg {...common}><circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" opacity="0.4" /><path d="M7 3.25A3.75 3.75 0 0 1 7 10.75Z" fill="currentColor" /></svg>;
    case 'review': return <svg {...common}><circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" opacity="0.4" /><path d="M7 3.25a3.75 3.75 0 1 1-2.65 6.4L7 7Z" fill="currentColor" /></svg>;
    case 'done': return <svg {...common}><circle cx="7" cy="7" r="5.75" fill="currentColor" /><path d="M4.6 7.15 6.3 8.8l3.1-3.4" stroke="var(--background)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
    case 'blocked': return <svg {...common}><circle cx="7" cy="7" r="5.25" stroke="currentColor" strokeWidth="1.5" /><path d="M4.6 7h4.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>;
  }
}

const RING_TONE: Record<PlanProgress['tone'], string> = {
  success: 'text-success', act: 'text-act', danger: 'text-danger', muted: 'text-muted-foreground',
};
const PRIORITY_TONE: Record<PlanPriority, string> = {
  none: 'text-muted-foreground', low: 'text-act', medium: 'text-act', high: 'text-act', urgent: 'text-danger',
};
const PRIORITY_BARS: Record<PlanPriority, number> = { none: 0, low: 1, medium: 2, high: 3, urgent: 3 };
const PRIORITY_BAR_BASELINE = 11.875;
const PRIORITY_BAR_GEOMETRY = [
  { x: 1.25, height: 4.25 },
  { x: 5.6, height: 7 },
  { x: 9.95, height: 9.75 },
] as const;
const PRIORITY_BAR_DASH = { y: 5.75, height: 2.5 } as const;

export function PlanPriorityGlyph({ priority, size = 'xsm' }: { priority: PlanPriority; size?: 'xsm' | 'sm' }): React.JSX.Element {
  const dimension = size === 'sm' ? 14 : 12;
  const common = { viewBox: '0 0 14 14', width: dimension, height: dimension, fill: 'none' as const, 'aria-hidden': true, focusable: 'false' as const, className: `shrink-0 ${PRIORITY_TONE[priority]}` };
  if (priority === 'urgent') return <svg {...common}><rect x="1" y="1" width="12" height="12" rx="3.25" fill="currentColor" /><rect x="6.25" y="3.4" width="1.5" height="4.6" rx="0.75" fill="var(--card)" /><rect x="6.25" y="9.1" width="1.5" height="1.5" rx="0.75" fill="var(--card)" /></svg>;
  const lit = PRIORITY_BARS[priority];
  return <svg {...common}>{PRIORITY_BAR_GEOMETRY.map((bar, index) => <rect key={bar.x} x={bar.x} y={priority === 'none' ? PRIORITY_BAR_DASH.y : PRIORITY_BAR_BASELINE - bar.height} width="2.8" height={priority === 'none' ? PRIORITY_BAR_DASH.height : bar.height} rx="1.1" fill="currentColor" opacity={priority === 'none' ? 0.85 : index < lit ? 1 : 0.26} />)}</svg>;
}

export function SubPlanProgressRing({ progress }: { progress: PlanProgress }): React.JSX.Element {
  const radius = 4.75;
  const circumference = 2 * Math.PI * radius;
  const filled = circumference * Math.min(1, Math.max(0, progress.fraction));
  return <Tooltip content={progress.label} hasHoverIndication={false}><span role="img" tabIndex={0} aria-label={progress.label} onKeyDown={(event) => event.stopPropagation()} className={`inline-flex shrink-0 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 ${RING_TONE[progress.tone]}`}>
    <svg viewBox="0 0 12 12" width={12} height={12} fill="none" focusable="false" aria-hidden="true"><circle cx="6" cy="6" r={radius} stroke="currentColor" strokeWidth="1.5" opacity="0.25" />{filled > 0 && <circle cx="6" cy="6" r={radius} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeDasharray={`${filled} ${circumference - filled}`} transform="rotate(-90 6 6)" />}</svg>
  </span></Tooltip>;
}

export function PlanAuthorMark({ source }: { source: 'human' | 'ai' }): React.JSX.Element {
  return <span aria-hidden="true" className="shrink-0 text-muted-foreground"><Icon icon={source === 'ai' ? AgentMarkGlyph : HumanMarkGlyph} size="xsm" color="inherit" /></span>;
}
