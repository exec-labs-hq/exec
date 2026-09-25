type WorkspaceTabIdPrefix =
  | 'chat'
  | 'goal'
  | 'edit'
  | 'diff'
  | 'review-finding'
  | 'terminal'
  | 'markdown'
  | 'output'
  | 'browser'
  | 'computer';

let fallbackId = 0;

export function createWorkspaceTabId(prefix: WorkspaceTabIdPrefix): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return `${prefix}:${crypto.randomUUID()}`;
  fallbackId += 1;
  return `${prefix}:local-${fallbackId}`;
}
