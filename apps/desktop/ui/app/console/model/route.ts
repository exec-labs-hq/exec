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

type PlansRouteKey = 'plans' | 'kanban' | 'artifacts';
type LoopsRouteKey = 'loops' | 'loop-new' | 'loop-templates' | `loops:project:${string}` | `loop:${string}`;

export type ConsoleRoute =
  | { kind: 'home'; key: 'home' }
  | { kind: 'live'; key: 'live' }
  | { kind: 'memory'; key: 'memory' }
  | { kind: 'profile' }
  | { kind: 'new-work' }
  | { kind: 'thread'; threadId: string }
  | { kind: 'session'; sessionId: string }
  | { kind: 'settings'; key: SettingsRouteKey }
  | { kind: 'plans'; key: PlansRouteKey }
  | { kind: 'archived-plan'; key: `archived-plan:${string}`; planId: string }
  | { kind: 'loops'; key: LoopsRouteKey };

/** The Plans shape consumed by the route composition boundary. */
export type ConsolePlansRoute =
  | { kind: 'plans'; view: 'list' | 'board' }
  | { kind: 'archived-plan'; planId: string }
  | null;

/** Render-safe route projections owned by Console navigation. */
export interface ConsoleRouteSelection<PageSpec> {
  cadenceRoute: ConsolePlansRoute;
  isHome: boolean;
  isLive: boolean;
  isSettingsRoute: boolean;
  isSettingsUsageRoute: boolean;
  pageSpec: PageSpec | undefined;
}

const HOME_ROUTE: ConsoleRoute = { kind: 'home', key: 'home' };

/** Exact legacy keys whose route meaning has no parameter. */
const STATIC_ROUTES = new Map<string, ConsoleRoute>([
  ['home', HOME_ROUTE],
  ['live', { kind: 'live', key: 'live' }],
  ['memory', { kind: 'memory', key: 'memory' }],
  ['profile', { kind: 'profile' }],
  ['new', { kind: 'new-work' }],
  ['settings', { kind: 'settings', key: 'settings' }],
  ['workspace', { kind: 'settings', key: 'workspace' }],
  ['skills', { kind: 'settings', key: 'skills' }],
  ['voice', { kind: 'settings', key: 'voice' }],
  ['perms', { kind: 'settings', key: 'perms' }],
  ['notifications', { kind: 'settings', key: 'notifications' }],
  ['plans', { kind: 'plans', key: 'plans' }],
  ['kanban', { kind: 'plans', key: 'kanban' }],
  ['artifacts', { kind: 'plans', key: 'artifacts' }],
  ['loops', { kind: 'loops', key: 'loops' }],
  ['loop-new', { kind: 'loops', key: 'loop-new' }],
  ['loop-templates', { kind: 'loops', key: 'loop-templates' }],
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
  if (value.startsWith('archived-plan:')) {
    const planId = value.slice('archived-plan:'.length);
    return planId ? { kind: 'archived-plan', key: value as `archived-plan:${string}`, planId } : HOME_ROUTE;
  }
  if (value.startsWith('loops:project:')) {
    const projectId = value.slice('loops:project:'.length);
    return projectId ? { kind: 'loops', key: value as `loops:project:${string}` } : HOME_ROUTE;
  }
  if (value.startsWith('loop:')) {
    const loopId = value.slice('loop:'.length);
    return loopId ? { kind: 'loops', key: value as `loop:${string}` } : HOME_ROUTE;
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
  const cadenceRoute: ConsolePlansRoute = parsed.kind === 'plans'
    ? { kind: 'plans', view: parsed.key === 'artifacts' ? 'list' : 'board' }
    : parsed.kind === 'archived-plan'
      ? { kind: 'archived-plan', planId: parsed.planId }
      : null;
  const isSettingsRoute = route === 'settings'
    || route === 'skills'
    || route === 'voice'
    || route === 'perms'
    || route === 'notifications'
    || route.startsWith('settings:');

  return {
    cadenceRoute,
    isHome: route === 'home',
    isLive: route === 'live',
    isSettingsRoute,
    isSettingsUsageRoute: route === 'settings:usage',
    pageSpec: pages[route],
  };
}
