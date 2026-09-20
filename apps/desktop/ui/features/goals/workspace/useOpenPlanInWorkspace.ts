import { useCallback } from 'react';

interface OpenPlanInWorkspacePorts {
  plans: { plans: ReadonlyArray<{ id: string }> };
  navigation: {
    confirmLeave: () => Promise<boolean>;
    navigateAfterLeaveConfirmed: (route: string) => void;
  };
}

/** Standalone cloud Plans use their existing Plan screen until attached to a Goal. */
export function useOpenPlanInWorkspace(ports: OpenPlanInWorkspacePorts) {
  const openPlanInWorkspace = useCallback(async (planId: string): Promise<boolean> => {
    const plan = ports.plans.plans.find((candidate) => candidate.id === planId);
    if (!plan) return false;
    if (!(await ports.navigation.confirmLeave())) return false;
    ports.navigation.navigateAfterLeaveConfirmed(`archived-plan:${planId}`);
    return true;
  }, [ports]);
  return { openPlanInWorkspace };
}
