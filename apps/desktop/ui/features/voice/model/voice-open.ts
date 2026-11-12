/**
 * Where the spoken `open` function takes the person: one of Exec's screens, a project, or the task
 * their latest request on this call went to.
 *
 * Why: a voice-first person asks to see things instead of clicking to them. Showing is all this does,
 * so it never changes where work goes or what any agent does.
 * Pure data in and out; `useVoiceTools` carries out the result.
 */

import { noWorktreeSentence, type ProjectOption } from './destination.js';
import { matchName } from './voice-match.js';
import type { VoiceToolOutput } from './voice-tool-context.js';

/** Console route keys (`app/console/model/route.ts`) for each screen in core's `OPEN_SCREENS`. */
export const SCREEN_ROUTES: Readonly<Record<string, string>> = {
  home: 'home',
  loops: 'loops',
  plans: 'plans',
  memory: 'memory',
  library: 'library',
  settings: 'settings',
  agent_settings: 'settings:agents',
  voice_settings: 'voice',
  permissions: 'perms',
  notification_settings: 'settings:notifications',
  usage: 'settings:usage',
};
export const LATEST_TASK = 'latest_task';

export type OpenTarget = { kind: 'route'; route: string; shows: string } | { kind: 'latest_task' };
export type OpenResolution = { ok: true; target: OpenTarget } | { ok: false; output: VoiceToolOutput };

const refuse = (error: string, extra: VoiceToolOutput = {}): OpenResolution => ({ ok: false, output: { ok: false, error, ...extra } });
const names = (projects: readonly ProjectOption[]): string[] => projects.map((project) => project.repositoryName);

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export function resolveOpen(args: Record<string, unknown>, projects: readonly ProjectOption[]): OpenResolution {
  const screen = text(args.screen);
  const project = text(args.project);
  if (screen !== '' && project !== '') return refuse('Open a screen or a project, not both.');
  if (screen === LATEST_TASK) return { ok: true, target: { kind: 'latest_task' } };
  if (screen !== '') {
    const route = Object.hasOwn(SCREEN_ROUTES, screen) ? SCREEN_ROUTES[screen] : undefined;
    return route ? { ok: true, target: { kind: 'route', route, shows: screen.replace(/_/g, ' ') } }
      : refuse(`There is no screen called "${screen}".`, { screens: [...Object.keys(SCREEN_ROUTES), LATEST_TASK] });
  }
  if (project === '') return refuse('Which screen or project?');
  const match = matchName(project, projects, (item) => item.repositoryName);
  if (match.kind === 'many') return refuse('That could be more than one project. Ask which.', { projects: names(match.items) });
  if (match.kind === 'none') return refuse(`There is no project called "${project}".`, { projects: names(projects) });
  const { threadId, repositoryName } = match.item;
  if (threadId === null) return refuse(noWorktreeSentence(repositoryName));
  return { ok: true, target: { kind: 'route', route: `thread:${threadId}`, shows: repositoryName } };
}
