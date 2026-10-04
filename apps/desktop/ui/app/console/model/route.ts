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

type GoalsRouteKey = 'goals' | 'plans' | 'kanban' | 'artifacts';
type LoopsRouteKey = 'loops' | 'loop-new' | 'loop-templates' | `loops:project:${string}` | `loop:${string}`;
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
  | { kind: 'goals'; key: GoalsRouteKey }
  | { kind: 'loops'; key: LoopsRouteKey }
  | { kind: 'memory'; key: MemoryRouteKey };

/** The Plans board surface (route kind `goals`, kept for saved routes) consumed by the route composition boundary. */
export type ConsoleGoalsRoute = { kind: 'goals' } | null;

/** The memory route surface consumed by the route composition boundary. */
export type ConsoleMemoryRoute = { kind: 'memory'; key: MemoryRouteKey } | null;

/** Render-safe route projections owned by Console navigation. */
export interface ConsoleRouteSelection<PageSpec> {
  goalsRoute: ConsoleGoalsRoute;
  memoryRoute: ConsoleMemoryRoute;
  isHome: boolean;
  isLive: boolean;
  isMemoryRoute: boolean;
  isSettingsRoute: boolean;
  isSettingsUsageRoute: boolean;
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
  ['goals', { kind: 'goals', key: 'goals' }],
  // Keep previous Goal entry points usable while dropping their Plan views.
  ['plans', { kind: 'goals', key: 'plans' }],
  ['kanban', { kind: 'goals', key: 'kanban' }],
  ['artifacts', { kind: 'goals', key: 'artifacts' }],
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
 * Keep the historic settings aliases explicit: `workspace` remains a Settings
 * tab, but it does not activate the full-screen settings overlay by itself.
 */
export function selectConsoleRoute<PageSpec>(
  route: string,
  pages: Readonly<Record<string, PageSpec>>,
): ConsoleRouteSelection<PageSpec> {
  const parsed = parseConsoleRoute(route);
  const goalsRoute: ConsoleGoalsRoute = parsed.kind === 'goals' ? { kind: 'goals' } : null;
  const memoryRoute: ConsoleMemoryRoute = parsed.kind === 'memory' ? parsed : null;
  const isSettingsRoute = route === 'settings'
    || route === 'skills'
    || route === 'voice'
    || route === 'perms'
    || route === 'notifications'
    || route.startsWith('settings:');

  return {
    goalsRoute,
    memoryRoute,
    isHome: route === 'home',
    isLive: route === 'live',
    isMemoryRoute: parsed.kind === 'memory',
    isSettingsRoute,
    isSettingsUsageRoute: route === 'settings:usage',
    pageSpec: pages[route],
  };
}
