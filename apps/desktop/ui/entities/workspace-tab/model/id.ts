type WorkspaceTabIdPrefix =
  | 'chat'
  | 'edit'
  | 'diff'
  | 'terminal'
  | 'markdown'
  | 'output'
  | 'browser'
  | 'canvas'
  | 'computer'
  | 'artifact'
  | 'preview';

let fallbackId = 0;

export function createWorkspaceTabId(prefix: WorkspaceTabIdPrefix): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return `${prefix}:${crypto.randomUUID()}`;
  fallbackId += 1;
  return `${prefix}:local-${fallbackId}`;
}
