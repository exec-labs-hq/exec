import { ConsoleRouteContent } from './ConsoleRouteContent.js';
import { NotificationsPage } from '../../../features/notifications/public.js';
import { GoalsPage, runResumeWakes } from '../../../features/goals/public.js';
import { MemoryPage } from '../../../features/memory/public.js';
import { PlaceholderPage } from '../model/pages.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

export function ConsoleFeatureRoutes({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { conversation, goals, root, shell, workspace: workspaceRuntime } = ports;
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
      goals={{
        active: routeState.goalsRoute !== null,
        renderGoals: () => (
          <GoalsPage
            repositories={workspace.repositories.map(({ id, name }) => ({ id, name }))}
            activeRepositoryId={workspaceRuntime.activeRepository?.id ?? null}
            organizationId={conversation.activeOrganizationId}
            currentUserId={root.currentUser?.id ?? null}
            onOpenGoal={(item, initialView) => {
              void goals.openGoalInWorkspace(item, initialView).catch((error: unknown) => {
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
      }}
      memory={{
        active: routeState.isMemoryRoute,
        renderMemory: () => (
          <MemoryPage
            route={route}
            userId={root.currentUser?.id ?? null}
            userImageUrl={root.currentUser?.imageUrl ?? null}
            activeProjectId={workspaceRuntime.activeRepository?.path ?? workspaceRuntime.activeRepository?.id ?? null}
            activeProjectName={workspaceRuntime.activeRepository?.name ?? null}
            onNavigate={shell.navigate}
          />
        ),
      }}
      placeholder={{
        visible: !(routeState.isHome || routeState.isLive || routeState.isSettingsRoute || route === 'notifications'
          || routeState.goalsRoute !== null || !!conversation.route || routeState.isMemoryRoute),
        render: () => routeState.pageSpec ? <PlaceholderPage spec={routeState.pageSpec} /> : null,
      }}
    />
  );
}
