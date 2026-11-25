export interface PlanRouteTarget {
  repositoryId: string;
  folder: string;
}

const TARGET = /^plans:([A-Za-z0-9_-]{1,128}):(EXE-[1-9][0-9]{0,8}-[a-z0-9-]{1,40})$/;

export function parsePlanRouteTarget(route: string): PlanRouteTarget | null {
  const match = TARGET.exec(route);
  return match ? { repositoryId: match[1]!, folder: match[2]! } : null;
}

export function planRouteKey({ repositoryId, folder }: PlanRouteTarget): string {
  return `plans:${repositoryId}:${folder}`;
}

export function isPlansRoute(route: string): boolean {
  return route === 'plans' || parsePlanRouteTarget(route) !== null;
}
