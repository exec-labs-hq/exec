import type { PlanStatus, SubPlanStatus } from './contracts.js';

export type PlanDisplayStatus = Exclude<PlanStatus, 'backlog' | 'planning'> | 'draft';

export interface PlanLike {
  status: PlanStatus;
  confirmedPlanRevisionId?: string;
}

export function planDisplayStatus(status: PlanStatus): PlanDisplayStatus {
  return status === 'backlog' || status === 'planning' ? 'in_progress' : status;
}

export function planLaneStatus(plan: PlanLike): PlanDisplayStatus {
  return plan.confirmedPlanRevisionId ? planDisplayStatus(plan.status) : 'draft';
}

export function planStatusMeta(plan: PlanLike): {
  variant: 'neutral' | 'success' | 'accent' | 'warning' | 'error';
  label: string;
} {
  switch (planLaneStatus(plan)) {
    case 'draft': return { variant: 'neutral', label: 'Draft' };
    case 'done': return { variant: 'success', label: 'Done' };
    case 'in_progress': return { variant: 'accent', label: 'In progress' };
    case 'review': return { variant: 'warning', label: 'In review' };
    case 'blocked': return { variant: 'error', label: 'Blocked' };
  }
}

export function subPlanTone(status: SubPlanStatus): string {
  switch (status) {
    case 'done': return 'text-success';
    case 'in_progress': return 'text-primary';
    case 'blocked': return 'text-danger';
    default: return 'text-muted-foreground';
  }
}

export function relativeAgeIso(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '';
  const minutes = Math.max(1, Math.round((Date.now() - then) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}
