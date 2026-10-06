import { useEffect } from 'react';

import { parseLoopsRoute, type LoopsRoute } from '../model/route.js';

export interface UseLoopsRouteContextOptions {
  clearDraftOutsideNewRoute: (route: string) => void;
  route: string;
}

export interface LoopsRouteContext {
  route: LoopsRoute | null;
}

/** Owns Loop route parsing and clears Home's one-visit draft after departure. */
export function useLoopsRouteContext({
  clearDraftOutsideNewRoute,
  route,
}: UseLoopsRouteContextOptions): LoopsRouteContext {

  useEffect(() => {
    clearDraftOutsideNewRoute(route);
  }, [clearDraftOutsideNewRoute, route]);

  return {
    route: parseLoopsRoute(route),
  };
}
