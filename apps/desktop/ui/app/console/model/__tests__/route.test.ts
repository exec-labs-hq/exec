import { describe, expect, it } from 'vitest';

import { parseConsoleRoute, selectConsoleRoute } from '../route.js';

describe('parseConsoleRoute', () => {
  it.each([
    ['home', { kind: 'home', key: 'home' }],
    ['live', { kind: 'live', key: 'live' }],
    ['profile', { kind: 'profile' }],
    ['new', { kind: 'new-work' }],
    ['settings', { kind: 'settings', key: 'settings' }],
    ['settings:agents', { kind: 'settings', key: 'settings:agents' }],
    ['workspace', { kind: 'settings', key: 'workspace' }],
    ['skills', { kind: 'settings', key: 'skills' }],
    ['voice', { kind: 'settings', key: 'voice' }],
    ['perms', { kind: 'settings', key: 'perms' }],
    ['notifications', { kind: 'settings', key: 'notifications' }],
    ['goals', { kind: 'goals', key: 'goals' }],
    ['plans', { kind: 'goals', key: 'plans' }],
    ['kanban', { kind: 'goals', key: 'kanban' }],
    ['artifacts', { kind: 'goals', key: 'artifacts' }],
    ['loops', { kind: 'loops', key: 'loops' }],
    ['loop-new', { kind: 'loops', key: 'loop-new' }],
    ['loop-templates', { kind: 'loops', key: 'loop-templates' }],
    ['loops:project:project_1', { kind: 'loops', key: 'loops:project:project_1' }],
    ['thread:thread_1', { kind: 'thread', threadId: 'thread_1' }],
    ['session:session_1', { kind: 'session', sessionId: 'session_1' }],
    ['memory', { kind: 'memory', key: 'memory' }],
    ['memory:review', { kind: 'memory', key: 'memory:review' }],
    ['memory:trajectories', { kind: 'memory', key: 'memory:trajectories' }],
    ['memory:sources', { kind: 'memory', key: 'memory:sources' }],
    ['memory:first-run', { kind: 'memory', key: 'memory:first-run' }],
  ])('preserves the legacy %s route', (legacyRoute, expected) => {
    expect(parseConsoleRoute(legacyRoute)).toEqual(expected);
  });

  it.each([undefined, '', 'thread:', 'session:', 'archived-plan:', 'loops:project:', 'loop:', 'unknown-route'])(
    'falls back to Home for malformed or unknown input %j',
    (legacyRoute) => {
      expect(parseConsoleRoute(legacyRoute)).toEqual({ kind: 'home', key: 'home' });
    },
  );

  it('keeps route flags, Goal aliases, and unknown placeholders render-safe', () => {
    const pages = { profile: { title: 'Profile' } };

    expect(selectConsoleRoute('plans', pages)).toMatchObject({
      goalsRoute: { kind: 'goals' },
      isHome: false,
      isLive: false,
      isSettingsRoute: false,
      isSettingsUsageRoute: false,
      pageSpec: undefined,
    });
    expect(selectConsoleRoute('artifacts', pages).goalsRoute).toEqual({ kind: 'goals' });
    expect(selectConsoleRoute('archived-plan:plan_1', pages).goalsRoute).toBeNull();
    expect(selectConsoleRoute('settings:usage', pages)).toMatchObject({
      isSettingsRoute: true,
      isSettingsUsageRoute: true,
    });
    expect(selectConsoleRoute('workspace', pages).isSettingsRoute).toBe(false);
    expect(selectConsoleRoute('profile', pages).pageSpec).toEqual({ title: 'Profile' });
    expect(selectConsoleRoute('memory', pages)).toMatchObject({
      isMemoryRoute: true,
      memoryRoute: { kind: 'memory', key: 'memory' },
    });
    expect(selectConsoleRoute('memory:review', pages)).toMatchObject({
      isMemoryRoute: true,
      memoryRoute: { kind: 'memory', key: 'memory:review' },
    });
  });
});
