import { expect, test } from 'vitest';

import { OPEN_SCREENS } from '../../../../../../../packages/core/src/voice/live/tools.js';
import { parseConsoleRoute } from '../../../../app/console/model/route.js';
import { settingsTabForRoute } from '../../../settings/model/routes.js';
import { LATEST_TASK, resolveOpen, SCREEN_ROUTES } from '../voice-open.js';

const projects = [
  { repositoryId: 'r1', repositoryName: 'vox', threadId: 't1' },
  { repositoryId: 'r2', repositoryName: 'Exec Website', threadId: null },
];

test('every screen the voice may name has a route, and nothing else does', () => {
  expect([...Object.keys(SCREEN_ROUTES), LATEST_TASK].sort()).toEqual([...OPEN_SCREENS].sort());
});

test('each route is one the Console really shows, on the intended screen', () => {
  const kinds = Object.fromEntries(Object.entries(SCREEN_ROUTES).map(([screen, route]) => [screen, parseConsoleRoute(route).kind]));
  expect(kinds).toEqual({
    home: 'home', loops: 'loops', plans: 'plans', memory: 'memory', library: 'library', settings: 'settings',
    agent_settings: 'settings', voice_settings: 'settings', permissions: 'settings', notification_settings: 'settings', usage: 'settings',
  });
  const tabs = ['agent_settings', 'voice_settings', 'permissions', 'notification_settings', 'usage', 'settings']
    .map((screen) => settingsTabForRoute(SCREEN_ROUTES[screen]!));
  expect(tabs).toEqual(['agents', 'voice', 'permissions', 'notifications', 'usage', 'general']);
});

test('a screen resolves to its route and names what it shows', () => {
  expect(resolveOpen({ screen: 'voice_settings' }, projects)).toEqual({ ok: true, target: { kind: 'route', route: 'voice', shows: 'voice settings' } });
  expect(resolveOpen({ screen: 'latest_task' }, projects)).toEqual({ ok: true, target: { kind: 'latest_task' } });
});

test('a project is matched forgivingly and opened on its workspace', () => {
  expect(resolveOpen({ project: 'the Vox project' }, projects)).toEqual({ ok: true, target: { kind: 'route', route: 'thread:t1', shows: 'vox' } });
});

test('what cannot be opened is answered with a sentence and the choices', () => {
  expect(resolveOpen({ screen: 'toString' }, projects)).toMatchObject({ ok: false, output: { screens: expect.arrayContaining(['loops']) } });
  expect(resolveOpen({ project: 'nothing like it' }, projects)).toMatchObject({ ok: false, output: { projects: ['vox', 'Exec Website'] } });
  expect(resolveOpen({ project: 'Exec Website' }, projects)).toMatchObject({ ok: false, output: { error: expect.stringContaining('no worktree') } });
  expect(resolveOpen({ screen: 'loops', project: 'vox' }, projects)).toMatchObject({ ok: false });
  expect(resolveOpen({}, projects)).toMatchObject({ ok: false, output: { error: 'Which screen or project?' } });
});
