import type { MemoryApiStatus, MemoryHit } from './contracts.js';

export function kindBadge(kind: MemoryHit['kind']): string {
  switch (kind) {
    case 'trace':
      return 'neutral';
    case 'fact':
      return 'blue';
    case 'episode':
      return 'green';
    case 'standing_context':
      return 'purple';
  }
}

export function kindLabel(kind: MemoryHit['kind']): string {
  switch (kind) {
    case 'trace':
      return 'Trace';
    case 'fact':
      return 'Fact';
    case 'episode':
      return 'Episode';
    case 'standing_context':
      return 'Standing';
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function statusCopy(status: MemoryApiStatus): string {
  switch (status) {
    case 'ready':
      return 'Local memory ready';
    case 'disabled':
      return 'Local memory is off';
    case 'error':
      return 'Local memory unavailable';
  }
}

export function compactScope(hit: MemoryHit): string {
  const scope = hit.scope;
  if (scope.kind === 'workspace') return 'workspace';
  if (scope.kind === 'session') return 'session';
  return 'user';
}

export function sourceLabel(hit: MemoryHit): string {
  return hit.source.id ? `${hit.source.kind}:${hit.source.id}` : hit.source.kind;
}
