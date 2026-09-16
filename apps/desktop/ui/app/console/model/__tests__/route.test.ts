import { describe, expect, it } from 'vitest';

import { parseConsoleRoute, selectConsoleRoute } from '../route.js';

describe('parseConsoleRoute', () => {
  it.each([
    ['home', { kind: 'home', key: 'home' }],
    ['live', { kind: 'live', key: 'live' }],
    ['memory', { kind: 'memory', key: 'memory' }],
    ['profile', { kind: 'profile' }],
    ['new', { kind: 'new-work' }],
    ['settings', { kind: 'settings', key: 'settings' }],
    ['settings:agents', { kind: 'settings', key: 'settings:agents' }],
    ['workspace', { kind: 'settings', key: 'workspace' }],
    ['skills', { kind: 'settings', key: 'skills' }],
    ['voice', { kind: 'settings', key: 'voice' }],
    ['perms', { kind: 'settings', key: 'perms' }],
    ['notifications', { kind: 'settings', key: 'notifications' }],
    ['plans', { kind: 'plans', key: 'plans' }],
    ['kanban', { kind: 'plans', key: 'kanban' }],
    ['artifacts', { kind: 'plans', key: 'artifacts' }],
    ['archived-plan:plan_1', { kind: 'archived-plan', key: 'archived-plan:plan_1', planId: 'plan_1' }],
    ['loops', { kind: 'loops', key: 'loops' }],
    ['loop-new', { kind: 'loops', key: 'loop-new' }],
    ['loop-templates', { kind: 'loops', key: 'loop-templates' }],
    ['loops:project:project_1', { kind: 'loops', key: 'loops:project:project_1' }],
    ['loop:loop_1:runs', { kind: 'loops', key: 'loop:loop_1:runs' }],
    ['thread:thread_1', { kind: 'thread', threadId: 'thread_1' }],
    ['session:session_1', { kind: 'session', sessionId: 'session_1' }],
  ])('preserves the legacy %s route', (legacyRoute, expected) => {
    expect(parseConsoleRoute(legacyRoute)).toEqual(expected);
  });

  it.each([undefined, '', 'thread:', 'session:', 'archived-plan:', 'loops:project:', 'loop:', 'unknown-route'])(
    'falls back to Home for malformed or unknown input %j',
    (legacyRoute) => {
      expect(parseConsoleRoute(legacyRoute)).toEqual({ kind: 'home', key: 'home' });
    },
  );

  it('keeps route flags, Plan aliases, and unknown placeholders render-safe', () => {
    const pages = { profile: { title: 'Profile' } };

    expect(selectConsoleRoute('plans', pages)).toMatchObject({
      cadenceRoute: { kind: 'plans', view: 'board' },
      isHome: false,
      isLive: false,
      isSettingsRoute: false,
      isSettingsUsageRoute: false,
      pageSpec: undefined,
    });
    expect(selectConsoleRoute('artifacts', pages).cadenceRoute).toEqual({ kind: 'plans', view: 'list' });
    expect(selectConsoleRoute('archived-plan:plan_1', pages).cadenceRoute).toEqual({
      kind: 'archived-plan',
      planId: 'plan_1',
    });
    expect(selectConsoleRoute('settings:usage', pages)).toMatchObject({
      isSettingsRoute: true,
      isSettingsUsageRoute: true,
    });
    expect(selectConsoleRoute('workspace', pages).isSettingsRoute).toBe(false);
    expect(selectConsoleRoute('profile', pages).pageSpec).toEqual({ title: 'Profile' });
  });
});
