import { useEffect } from 'react';

import { useOrganization } from '../../../organization/OrganizationProvider.js';
import { parseLoopsRoute, type LoopsRoute } from '../model/route.js';

export interface UseLoopsRouteContextOptions {
  clearDraftOutsideNewRoute: (route: string) => void;
  route: string;
}

export interface LoopsRouteContext {
  activeOrganizationId: string | null;
  route: LoopsRoute | null;
}

/** Owns Loop route parsing and clears Home's one-visit draft after departure. */
export function useLoopsRouteContext({
  clearDraftOutsideNewRoute,
  route,
}: UseLoopsRouteContextOptions): LoopsRouteContext {
  const { active } = useOrganization();

  useEffect(() => {
    clearDraftOutsideNewRoute(route);
  }, [clearDraftOutsideNewRoute, route]);

  return {
    activeOrganizationId: active?.id ?? null,
    route: parseLoopsRoute(route),
  };
}
