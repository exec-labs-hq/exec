import { parsePlanRouteTarget, type PlanRouteTarget } from '../../../features/plans/navigation-public.js';

/**
 * The Console has fixed WebView entries rather than URL routing.
 * Keep its legacy navigation strings at this boundary until each route owns a
 * typed screen, so callers cannot invent an unrecognised destination.
 */

type SettingsRouteKey =
  | 'settings'
  | 'workspace'
  | 'skills'
  | 'voice'
  | 'perms'
  | 'notifications'
  | `settings:${string}`;

type LoopsRouteKey = 'loops' | 'loop-new' | 'loop-templates' | `loops:project:${string}` | `loop:${string}` | `loop-run:${string}:${string}`;
export type MemoryRouteKey =
  | 'memory'
  | 'memory:review'
  | 'memory:trajectories'
  | 'memory:sources'
  | 'memory:first-run'
  | `memory:${string}`;

export type ConsoleRoute =
  | { kind: 'home'; key: 'home' }
  | { kind: 'live'; key: 'live' }
  | { kind: 'profile' }
  | { kind: 'new-work' }
  | { kind: 'thread'; threadId: string }
  | { kind: 'session'; sessionId: string }
  | { kind: 'settings'; key: SettingsRouteKey }
  | ({ key: string } & Exclude<ConsolePlansRoute, null>)
  | { kind: 'library'; key: 'library' }
  | { kind: 'voice-history'; key: 'voice-history' }
  | { kind: 'loops'; key: LoopsRouteKey }
  | { kind: 'memory'; key: MemoryRouteKey };

/** The Plans board surface consumed by the route composition boundary. */
export type ConsolePlansRoute = { kind: 'plans'; target?: PlanRouteTarget } | null;

/** The memory route surface consumed by the route composition boundary. */
export type ConsoleMemoryRoute = { kind: 'memory'; key: MemoryRouteKey } | null;

/** Render-safe route projections owned by Console navigation. */
export interface ConsoleRouteSelection<PageSpec> {
  plansRoute: ConsolePlansRoute;
  memoryRoute: ConsoleMemoryRoute;
  isHome: boolean;
  isLive: boolean;
  isMemoryRoute: boolean;
  isSettingsRoute: boolean;
  isVoiceHistoryRoute: boolean;
  pageSpec: PageSpec | undefined;
}

const HOME_ROUTE: ConsoleRoute = { kind: 'home', key: 'home' };

/** Exact legacy keys whose route meaning has no parameter. */
const STATIC_ROUTES = new Map<string, ConsoleRoute>([
  ['home', HOME_ROUTE],
  ['live', { kind: 'live', key: 'live' }],
  ['profile', { kind: 'profile' }],
  ['new', { kind: 'new-work' }],
  ['settings', { kind: 'settings', key: 'settings' }],
  ['workspace', { kind: 'settings', key: 'workspace' }],
  ['skills', { kind: 'settings', key: 'skills' }],
  ['voice', { kind: 'settings', key: 'voice' }],
  ['perms', { kind: 'settings', key: 'perms' }],
  ['notifications', { kind: 'settings', key: 'notifications' }],
  ['plans', { kind: 'plans', key: 'plans' }],
  ['library', { kind: 'library', key: 'library' }],
  ['voice-history', { kind: 'voice-history', key: 'voice-history' }],
  ['loops', { kind: 'loops', key: 'loops' }],
  ['loop-new', { kind: 'loops', key: 'loop-new' }],
  ['loop-templates', { kind: 'loops', key: 'loop-templates' }],
  ['memory', { kind: 'memory', key: 'memory' }],
  ['memory:review', { kind: 'memory', key: 'memory:review' }],
  ['memory:trajectories', { kind: 'memory', key: 'memory:trajectories' }],
  ['memory:sources', { kind: 'memory', key: 'memory:sources' }],
  ['memory:first-run', { kind: 'memory', key: 'memory:first-run' }],
]);

/**
 * Parses existing navigation strings, including native event payloads.
 * Unknown or malformed input returns Home, the safe route with no workspace
 * action, rather than retaining an unrenderable string in navigation history.
 */
export function parseConsoleRoute(value: unknown): ConsoleRoute {
  if (typeof value !== 'string') return HOME_ROUTE;

  const staticRoute = STATIC_ROUTES.get(value);
  if (staticRoute) return staticRoute;

  const planTarget = parsePlanRouteTarget(value);
  if (planTarget) return { kind: 'plans', key: value, target: planTarget };

  if (value.startsWith('thread:')) {
    const threadId = value.slice('thread:'.length);
    return threadId ? { kind: 'thread', threadId } : HOME_ROUTE;
  }
  if (value.startsWith('session:')) {
    const sessionId = value.slice('session:'.length);
    return sessionId ? { kind: 'session', sessionId } : HOME_ROUTE;
  }
  if (value.startsWith('settings:')) {
    return { kind: 'settings', key: value as `settings:${string}` };
  }
  if (value.startsWith('loops:project:')) {
    const projectId = value.slice('loops:project:'.length);
    return projectId ? { kind: 'loops', key: value as `loops:project:${string}` } : HOME_ROUTE;
  }
  if (value.startsWith('loop-run:')) {
    const ids = value.slice('loop-run:'.length).split(':');
    return ids.length === 2 && ids.every(Boolean) ? {kind: 'loops', key: value as `loop-run:${string}:${string}`} : {kind: 'loops', key: 'loops'};
  }
  if (value.startsWith('loop:')) {
    const loopId = value.slice('loop:'.length);
    return loopId ? { kind: 'loops', key: value as `loop:${string}` } : HOME_ROUTE;
  }
  if (value.startsWith('memory:')) {
    const memoryKey = value.slice('memory:'.length);
    return memoryKey ? { kind: 'memory', key: value as `memory:${string}` } : { kind: 'memory', key: 'memory' };
  }
  return HOME_ROUTE;
}

/** The renderer key for a route that changes the visible Console surface. */
export function routeKeyFor(route: Exclude<ConsoleRoute, { kind: 'profile' | 'new-work' | 'thread' | 'session' }>): string {
  return route.key;
}

/**
 * Derive every app-owned render flag from the legacy route string in one place.
 *
 * Keep the historic settings aliases explicit: `workspace` and `notifications`
 * do not activate the full-screen settings overlay; `settings:notifications` does.
 */
export function selectConsoleRoute<PageSpec>(
  route: string,
  pages: Readonly<Record<string, PageSpec>>,
): ConsoleRouteSelection<PageSpec> {
  const parsed = parseConsoleRoute(route);
  const plansRoute: ConsolePlansRoute = parsed.kind === 'plans' ? { kind: 'plans', target: parsed.target } : null;
  const memoryRoute: ConsoleMemoryRoute = parsed.kind === 'memory' ? parsed : null;
  const isSettingsRoute = route === 'settings'
    || route === 'skills'
    || route === 'voice'
    || route === 'perms'
    || route.startsWith('settings:');
  return {
    plansRoute,
    memoryRoute,
    isHome: route === 'home',
    isLive: route === 'live',
    isMemoryRoute: parsed.kind === 'memory',
    isSettingsRoute,
    isVoiceHistoryRoute: parsed.kind === 'voice-history',
    pageSpec: pages[route],
  };
}
