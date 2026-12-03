import { describe, expect, it } from 'vitest';

import * as notificationsPublic from '../../../../features/notifications/public.js';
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
    ['plans', { kind: 'plans', key: 'plans' }],
    ['plans:repo_1:EXE-42-launch', { kind: 'plans', key: 'plans:repo_1:EXE-42-launch', target: { repositoryId: 'repo_1', folder: 'EXE-42-launch' } }],
    ['library', { kind: 'library', key: 'library' }],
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

  it.each([undefined, '', 'thread:', 'session:', 'archived-plan:', 'loops:project:', 'loop:', 'unknown-route', 'goals', 'kanban', 'artifacts', 'plans:repo_1:../EXE-2-x'])(
    'falls back to Home for malformed or unknown input %j',
    (legacyRoute) => {
      expect(parseConsoleRoute(legacyRoute)).toEqual({ kind: 'home', key: 'home' });
    },
  );

  it('keeps route flags, Plans, and unknown placeholders render-safe', () => {
    const pages = { profile: { title: 'Profile' } };

    expect(selectConsoleRoute('plans', pages)).toMatchObject({
      plansRoute: { kind: 'plans' },
      isHome: false,
      isLive: false,
      isSettingsRoute: false,
      pageSpec: undefined,
    });
    expect(selectConsoleRoute('artifacts', pages).plansRoute).toBeNull();
    expect(selectConsoleRoute('archived-plan:plan_1', pages).plansRoute).toBeNull();
    expect(selectConsoleRoute('settings:usage', pages)).toMatchObject({
      isSettingsRoute: true,
    });
    expect(selectConsoleRoute('workspace', pages).isSettingsRoute).toBe(false);
    expect(selectConsoleRoute('notifications', pages).isSettingsRoute).toBe(false);
    expect(selectConsoleRoute('settings:notifications', pages).isSettingsRoute).toBe(true);
    expect('NotificationInbox' in notificationsPublic).toBe(false);
    expect('HOME_ROWS' in notificationsPublic).toBe(false);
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

  it('opens Voice history as a standalone surface alongside voice configuration', () => {
    expect(parseConsoleRoute('voice-history')).toEqual({ kind: 'voice-history', key: 'voice-history' });
    expect(selectConsoleRoute('voice-history', {})).toMatchObject({
      isHome: false,
      isLive: false,
      isSettingsRoute: false,
      isVoiceHistoryRoute: true,
    });
    expect(selectConsoleRoute('settings:voice', {})).toMatchObject({ isSettingsRoute: true, isVoiceHistoryRoute: false });
  });
});
