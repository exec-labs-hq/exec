import { useNotificationOpener } from '../../../features/notifications/public.js';
import { HomeComposer, HomePage } from '../../../features/home/public.js';
import { NotificationInbox, TasksNotice } from '../../../features/notifications/public.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

export function ConsoleHomeRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { home, root, shell, conversation, composer } = ports;
  const openNotice = useNotificationOpener(root.currentUser?.id ?? null, shell.navigateExplicitly, ports.lifecycle.openTaskConversation);
  return (
    <section className="min-h-0 flex-1 overflow-y-auto" hidden={!root.routeState.isHome}>
      <HomePage
        workspace={root.workspace}
        composer={(
          <HomeComposer
            scopeId={root.taskRuntimeState.taskState.scopeId}
            taskRuntime={composer.taskComposerRuntime}
            repositories={root.workspace.repositories}
            selectedRepositoryId={root.homeDraft.homeRepositoryId}
            focusRequest={root.homeDraft.homeComposerFocusRequest}
            homeAgent={root.homeDraft.homeAgent}
            homeTerminalAgent={root.homeDraft.homeTerminalAgent}
            homeWorkMode={root.homeDraft.homeWorkMode}
            terminalAgents={conversation.promptTerminalAgents}
            setHomeAgent={root.homeDraft.setHomeAgent}
            setHomeRepositoryId={root.homeDraft.setHomeRepositoryId}
            setHomeTerminalAgent={root.homeDraft.setHomeTerminalAgent}
            setHomeWorkMode={root.homeDraft.setHomeWorkMode}
            onStartTerminalAgentFlow={home.startTerminalAgentFlow}
            onStartLoop={composer.startHomeLoop}
            onStartFreeFlow={home.startFreeFlow}
          />
        )}
        onOpenRepository={() => void shell.openLocalRepository()}
        onOpenGitHub={() => shell.setRepositoryAction('github')}
        onStartFromScratch={() => shell.setRepositoryAction('quick-start')}
        onOpenProfile={() => shell.navigate('profile')}
        notifications={
          <>
            <TasksNotice />
            <NotificationInbox
              onOpen={(view) => { if (view.action) void openNotice(view.id); }}
              onViewAll={() => shell.navigate('notifications')}
            />
          </>
        }
      />
    </section>
  );
}
