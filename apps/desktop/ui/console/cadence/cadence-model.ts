/** The cadence surfaces are all read-only views over the real cloud plan index.
 * A route id is always a plan id. */
export type CadenceRoute =
  | { kind: "plans"; view: "list" | "board" }
  | { kind: "plan"; planId: string };

/** Every route string that resolves to the Plans home, and the view it opens.
 *
 *  `plans` opens the Board. Lifecycle is what people come here to read: which
 *  plans are moving, which are waiting on a review, which are done. The list
 *  answers "where is the plan called X", which is a question you ask with the
 *  search field once you are already here.
 *
 *  `kanban` and `artifacts` are retained aliases: they are cheap, and they live
 *  in bookmarks, the command palette, and existing deep links. `artifacts`
 *  still opens the List, because that is the view it named. */
const PLANS_ROUTES = new Map<string, "list" | "board">([
  ["plans", "board"],
  ["kanban", "board"],
  ["artifacts", "list"],
]);

/** True for any route string that lands on the Plans home, so navigation chrome
 *  can mark one destination active without repeating the alias list. */
export function isPlansRoute(route: string): boolean {
  return PLANS_ROUTES.has(route);
}

export function parseCadenceRoute(route: string): CadenceRoute | null {
  // A Map rather than an object literal, so `constructor`, `toString`, and
  // `__proto__` are ordinary misses instead of inherited hits that would route
  // an unknown string to Plans with a non-string view.
  const view = PLANS_ROUTES.get(route);
  if (view) return { kind: "plans", view };
  const separator = route.indexOf(":");
  if (separator < 0) return null;
  const kind = route.slice(0, separator);
  const planId = route.slice(separator + 1);
  if (!planId) return null;
  if (kind === "cadence-plan") return { kind: "plan", planId };
  return null;
}
