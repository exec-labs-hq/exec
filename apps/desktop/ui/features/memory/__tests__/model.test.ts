import { describe, expect, it } from 'vitest';
import {
  isMemoryRoute,
  memoryRouteForDetail,
  memoryRouteForProcessingSession,
  memoryRouteForTab,
  parseMemorySubRoute,
} from '../model/routes.js';

describe('Memory Routes Model', () => {
  it('returns a session opened from learning to the learning view, without trusting arbitrary destinations', () => {
    expect(parseMemorySubRoute(memoryRouteForProcessingSession('traj_1'))).toEqual({
      tab: 'trajectories', trajectoryId: 'traj_1', returnToProcessing: true,
    });
    expect(parseMemorySubRoute('memory:trajectory:traj_1?from=other')).toEqual({
      tab: 'trajectories', trajectoryId: 'traj_1',
    });
  });
  it('correctly detects memory routes', () => {
    expect(isMemoryRoute('memory')).toBe(true);
    expect(isMemoryRoute('memory:review')).toBe(true);
    expect(isMemoryRoute('memory:detail:123')).toBe(true);
    expect(isMemoryRoute('home')).toBe(false);
    expect(isMemoryRoute('goals')).toBe(false);
  });

  it('parses top-level tabs and sub-routes', () => {
    expect(parseMemorySubRoute('memory')).toEqual({ tab: 'memories' });
    expect(parseMemorySubRoute('memory:memories')).toEqual({ tab: 'memories' });
    expect(parseMemorySubRoute('memory:review')).toEqual({ tab: 'review' });
    expect(parseMemorySubRoute('memory:review:processing')).toEqual({ tab: 'review', reviewView: 'processing' });
    expect(parseMemorySubRoute('memory:trajectories')).toEqual({ tab: 'trajectories' });
    expect(parseMemorySubRoute('memory:sources')).toEqual({ tab: 'sources' });
    expect(parseMemorySubRoute('memory:first-run')).toEqual({
      tab: 'memories',
      isFirstRun: true,
    });
    expect(parseMemorySubRoute('memory:detail:mem_1')).toEqual({
      tab: 'memories',
      memoryId: 'mem_1',
    });
    expect(parseMemorySubRoute('memory:candidate:cand_1')).toEqual({
      tab: 'review',
      candidateId: 'cand_1',
    });
    expect(parseMemorySubRoute('memory:trajectory:traj_1')).toEqual({
      tab: 'trajectories',
      trajectoryId: 'traj_1',
    });
    expect(parseMemorySubRoute('memory:source:src_1')).toEqual({
      tab: 'sources',
      sourceId: 'src_1',
    });
    expect(parseMemorySubRoute('unknown')).toEqual({ tab: 'memories' });
  });

  it('formats tab and detail routes', () => {
    expect(memoryRouteForTab('memories')).toBe('memory');
    expect(memoryRouteForTab('review')).toBe('memory:review');
    expect(memoryRouteForTab('trajectories')).toBe('memory:trajectories');
    expect(memoryRouteForTab('sources')).toBe('memory:sources');

    expect(memoryRouteForDetail('memory', 'm1')).toBe('memory:detail:m1');
    expect(memoryRouteForDetail('candidate', 'c1')).toBe('memory:candidate:c1');
    expect(memoryRouteForDetail('trajectory', 't1')).toBe('memory:trajectory:t1');
    expect(memoryRouteForDetail('source', 's1')).toBe('memory:source:s1');
  });

  it('keeps a project-scoped memory detail link scoped after All-projects navigation', () => {
    const route = memoryRouteForDetail('memory', 'm1', 'project:alpha');
    expect(parseMemorySubRoute(route)).toEqual({
      tab: 'memories',
      memoryId: 'm1',
      memoryProjectId: 'project:alpha',
    });
  });
});
