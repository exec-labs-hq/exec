/** Route strings that land on a Loops surface, and what they open. */
export type LoopsRoute =
  /** `projectId` narrows the index to one Project, which is how somebody who is
   *  already working in a Project reaches its Loops without searching. */
  | { kind: "index"; projectId: string | null }
  | { kind: "new" }
  /** The template shelf. A destination rather than a dialog, so a person can
   *  come back to it, and so leaving it is Back rather than Cancel. */
  | { kind: "templates" }
  | { kind: "loop"; loopId: string }
  | { kind: "run"; loopId: string; runId: string };

const LOOP_PREFIX = "loop:";

/**
 * Parse a route string.
 *
 * A Map lookup rather than an object literal, so `constructor`, `toString`, and
 * `__proto__` are ordinary misses instead of inherited hits that would route an
 * unknown string somewhere real.
 */
const STATIC_ROUTES = new Map<string, LoopsRoute>([
  ["loops", { kind: "index", projectId: null }],
  ["loop-new", { kind: "new" }],
  ["loop-templates", { kind: "templates" }],
]);

const PROJECT_PREFIX = "loops:project:";

export function parseLoopsRoute(route: string): LoopsRoute | null {
  if (route.startsWith('loop-run:')) {
    const ids = route.slice('loop-run:'.length).split(':');
    return ids.length === 2 && ids.every(Boolean) ? {kind: 'run', loopId: ids[0]!, runId: ids[1]!} : {kind: 'index', projectId: null};
  }
  const known = STATIC_ROUTES.get(route);
  if (known) return known;
  if (route.startsWith(PROJECT_PREFIX)) {
    const projectId = route.slice(PROJECT_PREFIX.length);
    return projectId ? { kind: "index", projectId } : null;
  }
  if (!route.startsWith(LOOP_PREFIX)) return null;
  const rest = route.slice(LOOP_PREFIX.length);
  if (!rest) return null;
  return rest.endsWith(":runs") ? null : { kind: "loop", loopId: rest };
}

/** True for any route that lands on a Loops surface, so the sidebar can mark one
 *  destination active without repeating the list. */
export function isLoopsRoute(route: string): boolean {
  return parseLoopsRoute(route) !== null;
}

/** The Loops index, narrowed to one Project. */
export function projectLoopsRoute(projectId: string): string {
  return `${PROJECT_PREFIX}${projectId}`;
}

/** The template shelf. */
export const LOOP_TEMPLATES_ROUTE = "loop-templates";

export function loopRoute(loopId: string): string {
  return `${LOOP_PREFIX}${loopId}`;
}

export function loopRunRoute(loopId: string, runId: string): string {
  return `loop-run:${loopId}:${runId}`;
}
