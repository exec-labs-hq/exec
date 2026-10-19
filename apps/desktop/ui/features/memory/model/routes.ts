/** Sub-route parsing and formatting for the Memory feature. */

export type MemoryTab = 'memories' | 'review' | 'trajectories' | 'sources';

export interface ParsedMemoryRoute {
  tab: MemoryTab;
  reviewView?: 'suggested' | 'processing';
  memoryId?: string;
  memoryProjectId?: string;
  candidateId?: string;
  trajectoryId?: string;
  /** Opened from the Processing list, so Back returns there. */
  returnToProcessing?: boolean;
  sourceId?: string;
  isFirstRun?: boolean;
}

export function isMemoryRoute(route: string): boolean {
  return route === 'memory' || route.startsWith('memory:');
}

export function parseMemorySubRoute(route: string): ParsedMemoryRoute {
  if (route === 'memory' || route === 'memory:memories') {
    return { tab: 'memories' };
  }
  if (route === 'memory:review') {
    return { tab: 'review' };
  }
  if (route === 'memory:review:processing') {
    return { tab: 'review', reviewView: 'processing' };
  }
  if (route === 'memory:trajectories') {
    return { tab: 'trajectories' };
  }
  if (route === 'memory:sources') {
    return { tab: 'sources' };
  }
  if (route === 'memory:first-run') {
    return { tab: 'memories', isFirstRun: true };
  }
  if (route.startsWith('memory:detail:')) {
    const detail = route.slice('memory:detail:'.length);
    const [memoryId, query] = detail.split('?', 2);
    const memoryProjectId = query ? new URLSearchParams(query).get('project') : null;
    return {
      tab: 'memories',
      memoryId,
      ...(memoryProjectId ? { memoryProjectId } : {}),
    };
  }
  if (route.startsWith('memory:candidate:')) {
    const candidateId = route.slice('memory:candidate:'.length);
    return { tab: 'review', candidateId };
  }
  if (route.startsWith('memory:trajectory:')) {
    const [trajectoryId, query] = route.slice('memory:trajectory:'.length).split('?', 2);
    return { tab: 'trajectories', trajectoryId,
      ...(new URLSearchParams(query).get('from') === 'processing' ? { returnToProcessing: true } : {}),
    };
  }
  if (route.startsWith('memory:source:')) {
    const sourceId = route.slice('memory:source:'.length);
    return { tab: 'sources', sourceId };
  }
  return { tab: 'memories' };
}

export function memoryRouteForProcessingSession(trajectoryId: string): string {
  return `${memoryRouteForDetail('trajectory', trajectoryId)}?from=processing`;
}

export function memoryRouteForTab(tab: MemoryTab): string {
  switch (tab) {
    case 'memories':
      return 'memory';
    case 'review':
      return 'memory:review';
    case 'trajectories':
      return 'memory:trajectories';
    case 'sources':
      return 'memory:sources';
  }
}

export function memoryRouteForDetail(
  kind: 'memory' | 'candidate' | 'trajectory' | 'source',
  id: string,
  projectId?: string | null,
): string {
  switch (kind) {
    case 'memory':
      return `memory:detail:${id}${projectId ? `?${new URLSearchParams({ project: projectId })}` : ''}`;
    case 'candidate':
      return `memory:candidate:${id}`;
    case 'trajectory':
      return `memory:trajectory:${id}`;
    case 'source':
      return `memory:source:${id}`;
  }
}
