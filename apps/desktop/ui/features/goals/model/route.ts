const GOAL_ROUTE_KEYS = new Set(['goals', 'plans', 'kanban', 'artifacts']);

/** Recognizes current and legacy Goal destinations without reviving Plan views. */
export function isGoalsRoute(route: string): boolean {
  return GOAL_ROUTE_KEYS.has(route);
}
