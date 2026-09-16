import type { ChangeEntry } from '../../../../entities/workspace/model/files.js';

export interface VisibleGitStatus { label: 'M' | 'U' | 'D'; className: 'text-warning' | 'text-success' | 'text-danger'; }

export function visibleGitStatus(status: ChangeEntry['status']): VisibleGitStatus {
  if (status === 'D') return { label: 'D', className: 'text-danger' };
  if (status === 'U' || status === 'A') return { label: 'U', className: 'text-success' };
  return { label: 'M', className: 'text-warning' };
}
