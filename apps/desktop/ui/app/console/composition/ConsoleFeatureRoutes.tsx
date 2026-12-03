import { useNotificationOpener } from '../../../features/notifications/public.js';
import { ConsoleRouteContent } from './ConsoleRouteContent.js';
import { NotificationsPage } from '../../../features/notifications/public.js';
import { PlansPage } from '../../../features/plans/public.js';
import { MemoryPage } from '../../../features/memory/public.js';
import { LibraryPage } from '../../../features/library/public.js';
import { VoiceHistoryPage } from '../../../features/voice/public.js';
import { PlaceholderPage } from '../model/pages.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

export function ConsoleFeatureRoutes({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { conversation, plans, root, shell, workspace: workspaceRuntime } = ports;
  const { route, routeState, homeDraft, workspace } = root;
  const userId = root.currentUser?.id ?? null;
  const openNotice = useNotificationOpener(userId, shell.navigateExplicitly, ports.lifecycle.openTaskConversation, true);
  return (<>
    {routeState.isVoiceHistoryRoute && (
      <VoiceHistoryPage
        userId={userId}
        onOpenSettings={() => shell.navigate('settings:voice')}
      />
    )}
    <LibraryPage
      key={userId ?? 'signed-out'}
      active={route === 'library'}
      userId={userId}
      workspace={workspace}
      activeThreadId={workspaceRuntime.activeThreadId}
      workspaceTabs={workspaceRuntime.workspaceTabs}
      workspaceTabsByThreadRef={workspaceRuntime.workspaceTabsByThreadRef}
      onOpen={ports.library.open}
      onOpenBrowserUrl={ports.library.openBrowserUrl}
      openingId={ports.library.openingId}
      error={ports.library.error}
    />
    <ConsoleRouteContent
      loops={{
        route: conversation.route,
        projects: workspace.repositories,
        userId: root.currentUser?.id ?? null,
        workspaceThreads: workspace.threads,
        onOpenPlan: plans.openPlanInWorkspace,
        draftRequest: homeDraft.loopDraft?.goal,
        draftProjectId: homeDraft.loopDraft?.projectId,
        draftNotice: homeDraft.loopDraft?.notice,
        onNavigate: shell.navigate,
        onConfirmLeave: shell.confirmLeave,
        onNavigateAfterLeaveConfirmed: shell.navigateAfterLeaveConfirmed,
        onOpenThread: (threadId) => shell.navigateExplicitly(`thread:${threadId}`),
        onOpenWorkspace: (threadId, conversationId) => {
          void shell.runExplicitThreadAction(threadId, () => ports.workspaceCommands.openThreadConversation(threadId, conversationId));
        },
      }}
      notifications={{
        active: route === 'notifications',
        renderPage: () => <NotificationsPage onOpen={(view) => {
          if (view.action) void openNotice(view.id);
        }} />,
      }}
      plans={{
        active: routeState.plansRoute !== null,
        renderPlans: () => (
          <PlansPage
            key={route}
            repositories={workspace.repositories.map(({ id, name }) => ({ id, name }))}
            activeRepositoryId={workspaceRuntime.activeRepository?.id ?? null}
            target={routeState.plansRoute?.target}
            onOpenChat={(threadId) => shell.navigateExplicitly(`thread:${threadId}`)}
            onOpenPlanFile={plans.openPlanInWorkspace}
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
        visible: !(routeState.isHome || routeState.isLive || routeState.isSettingsRoute || routeState.isVoiceHistoryRoute || route === 'notifications'
          || routeState.plansRoute !== null || !!conversation.route || routeState.isMemoryRoute || route === 'library'),
        render: () => routeState.pageSpec ? <PlaceholderPage spec={routeState.pageSpec} /> : null,
      }}
    />
  </>);
}
