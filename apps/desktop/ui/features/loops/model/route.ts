/** Route strings that land on a Loops surface, and what they open. */
export type LoopsRoute =
  /** `projectId` narrows the index to one Project, which is how somebody who is
   *  already working in a Project reaches its Loops without searching. */
  | { kind: "index"; projectId: string | null }
  | { kind: "new" }
  /** The template shelf. A destination rather than a dialog, so a person can
   *  come back to it, and so leaving it is Back rather than Cancel. */
  | { kind: "templates" }
  | { kind: "loop"; loopId: string; tab: "overview" | "runs" };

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
  const known = STATIC_ROUTES.get(route);
  if (known) return known;
  if (route.startsWith(PROJECT_PREFIX)) {
    const projectId = route.slice(PROJECT_PREFIX.length);
    return projectId ? { kind: "index", projectId } : null;
  }
  if (!route.startsWith(LOOP_PREFIX)) return null;
  const rest = route.slice(LOOP_PREFIX.length);
  if (!rest) return null;
  // `loop:<id>` and `loop:<id>:runs`. The tab is part of the route so a refresh,
  // or a link somebody shared with themselves, returns to the same place.
  const separator = rest.lastIndexOf(":");
  if (separator > 0 && rest.slice(separator + 1) === "runs") {
    return { kind: "loop", loopId: rest.slice(0, separator), tab: "runs" };
  }
  return { kind: "loop", loopId: rest, tab: "overview" };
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

export function loopRoute(loopId: string, tab: "overview" | "runs" = "overview"): string {
  return tab === "runs" ? `${LOOP_PREFIX}${loopId}:runs` : `${LOOP_PREFIX}${loopId}`;
}
