import { ConsoleRouteContent } from './ConsoleRouteContent.js';
import { NotificationsPage } from '../../../features/notifications/public.js';
import { PlansPage } from '../../../features/goals/public.js';
import { ArchivedPlanPage } from '../../../features/goals/public.js';
import { PlaceholderPage } from '../model/pages.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import { planMatchesRepository } from '../../../features/goals/public.js';
import { runResumeWakes } from '../../../features/goals/public.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

export function ConsoleFeatureRoutes({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { conversation, plans, root, shell, workspace: workspaceRuntime } = ports;
  const { route, routeState, homeDraft, workspace } = root;
  return (
    <ConsoleRouteContent
      loops={{
        route: conversation.route,
        projects: workspace.repositories,
        organizationId: conversation.activeOrganizationId,
        draftObjective: homeDraft.loopDraft?.objective,
        draftProjectId: homeDraft.loopDraft?.projectId,
        draftNotice: homeDraft.loopDraft?.notice,
        onNavigate: shell.navigate,
        onOpenThread: (threadId) => shell.navigate(`thread:${threadId}`),
      }}
      notifications={{
        active: route === 'notifications',
        renderPage: () => <NotificationsPage onOpen={(view) => {
          if (view.action) shell.navigate(view.action.route);
        }} />,
      }}
      plans={{
        route: routeState.cadenceRoute,
        renderPlans: (initialView) => (
          <PlansPage
            initialView={initialView}
            unavailablePlanIds={new Set(root.cadence.plans
              .filter((plan) => !workspace.repositories.some((repository) => planMatchesRepository(plan, repository)))
              .map((plan) => plan.id))}
            onOpenPlan={(planId) => {
              void plans.openPlanInWorkspace(planId).catch((error: unknown) => {
                shell.setRepositoryFlowError(errorMessage(error));
              });
            }}
            repositories={workspace.repositories.map(({ id, name }) => ({ id, name }))}
            activeRepositoryId={workspaceRuntime.activeRepository?.id ?? null}
            organizationId={conversation.activeOrganizationId}
            currentUserId={root.currentUser?.id ?? null}
            onOpenGoal={(item, initialView) => {
              void plans.openGoalInWorkspace(item, initialView).catch((error: unknown) => {
                shell.setRepositoryFlowError(errorMessage(error));
              });
            }}
            onContinueGoalRun={async ({ id, threadId }) => {
              try {
                await runResumeWakes(id, threadId);
              } catch (error) {
                shell.setRepositoryFlowError(errorMessage(error));
              }
              shell.navigate(`thread:${threadId}`);
            }}
            onGoalBoardError={(error) => shell.setRepositoryFlowError(errorMessage(error))}
          />
        ),
        renderArchivedPlan: (planId) => <ArchivedPlanPage planId={planId} />,
      }}
      placeholder={{
        visible: !(routeState.isHome || routeState.isLive || routeState.isSettingsRoute || route === 'notifications'
          || !!routeState.cadenceRoute || !!conversation.route),
        render: () => routeState.pageSpec ? <PlaceholderPage spec={routeState.pageSpec} /> : null,
      }}
    />
  );
}
