import type { ChangeEntry } from './workspace-model.js';

export interface VisibleGitStatus {
  label: 'M' | 'U' | 'D';
  className: 'text-warning' | 'text-success' | 'text-danger';
}

/** Collapse native Git detail into the three states the compact row needs. */
export function visibleGitStatus(status: ChangeEntry['status']): VisibleGitStatus {
  if (status === 'D') return { label: 'D', className: 'text-danger' };
  if (status === 'U' || status === 'A') return { label: 'U', className: 'text-success' };
  return { label: 'M', className: 'text-warning' };
}
