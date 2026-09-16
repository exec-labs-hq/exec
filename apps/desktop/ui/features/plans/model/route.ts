/** The organization Plans destination is a read-only view over the cloud plan index. */
export type CadenceRoute =
  | { kind: "plans"; view: "list" | "board" }
  | { kind: "archived-plan"; planId: string };

const PLANS_ROUTES = new Map<string, "list" | "board">([
  ["plans", "board"],
  ["kanban", "board"],
  ["artifacts", "list"],
]);

/** True for every route string that lands on the Plans home. */
export function isPlansRoute(route: string): boolean {
  return PLANS_ROUTES.has(route);
}

export function parseCadenceRoute(route: string): CadenceRoute | null {
  // A Map makes prototype property names ordinary misses.
  const view = PLANS_ROUTES.get(route);
  if (view) return { kind: "plans", view };
  if (route.startsWith("archived-plan:") && route.length > "archived-plan:".length) {
    return { kind: "archived-plan", planId: route.slice("archived-plan:".length) };
  }
  return null;
}
