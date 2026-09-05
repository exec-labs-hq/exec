import type { CadenceRoute } from "./cadence-model.js";
import { PlansPage } from "./PlansPage.js";
import { PlanEditorPage } from "./plan/PlanEditorPage.js";
import type { RemotePlan } from "../../shared/plan-types.js";
import type { PlanImplementationRequest } from "./plan/plan-run.js";

export function CadenceSurface({
  route,
  onNavigate,
  onBindPlanRepository,
  onStartPlanImplementation,
}: {
  route: CadenceRoute;
  onNavigate: (target: string) => void;
  onBindPlanRepository: (plan: RemotePlan) => Promise<void>;
  onStartPlanImplementation: (request: PlanImplementationRequest) => Promise<void>;
}): React.JSX.Element {
  let content: React.JSX.Element;
  if (route.kind === "plans")
    content = <PlansPage initialView={route.view} onNavigate={onNavigate} />;
  else
    // Real, cloud-backed plan editor. The route id is the plan id, and it keys
    // the component: a plan is an identity, not a prop. Reusing one instance
    // across two plans would let a draft, digest, and slug belong to different
    // plans for as long as the new detail takes to arrive.
    content = (
      <PlanEditorPage
        key={route.planId}
        planId={route.planId}
        onNavigate={onNavigate}
        onBindPlanRepository={onBindPlanRepository}
        onStartPlanImplementation={onStartPlanImplementation}
      />
    );
  return (
    <div className="cadence-root relative h-full min-h-0 overflow-hidden">
      {content}
    </div>
  );
}
