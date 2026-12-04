import { HomeBots, HomeComposer, HomePage } from '../../../features/home/public.js';
import { useBotCreation } from '../../../features/tasks/public.js';
import { TasksNotice } from '../../../features/notifications/public.js';
import { useOnboardingActive, useVoiceUnlocked } from '../../../features/onboarding/public.js';
import { VOICE_LABELS } from '../../../features/voice/public.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

export function ConsoleHomeRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { home, root, shell, conversation, composer } = ports;
  const createBot = useBotCreation();
  const onboarding = useOnboardingActive();
  const voiceUnlocked = typeof useVoiceUnlocked === 'function' ? useVoiceUnlocked() : true;
  const destination = composer.promptDestination.home;
  const taskState = root.taskRuntimeState.taskState;
  const homeVoice = root.voiceInputEnabled && voiceUnlocked && !onboarding
    ? {
      live: root.voice.status.live,
      labels: VOICE_LABELS,
      onToggle: () => {
        if (!root.voice.status.live) {
          if (destination.kind === 'bot') {
            composer.voiceDestination.chooseDestination?.({ kind: 'tasks', conversationId: destination.id });
          } else if (destination.kind === 'project') {
            const repo = root.workspace.repositories.find((r) => r.id === destination.id);
            if (repo) {
              composer.voiceDestination.chooseDestination?.({ kind: 'project', repositoryId: repo.id, repositoryName: repo.name });
            }
          }
        }
        void root.voice.actions.toggle();
      },
    }
    : undefined;
  return (
    <section className="min-h-0 flex-1 overflow-y-auto bg-background surface-stage" hidden={!root.routeState.isHome}>
      <HomePage
        workspace={root.workspace}
        composer={(
          <HomeComposer
            taskRuntime={{ ...composer.taskComposerRuntime, ...(homeVoice ? { voice: homeVoice } : {}) }}
            missingDestination={destination.kind === 'none' ? destination.reason : null}
            onCreateBot={createBot ? () => createBot('composer', { agent: root.homeDraft.homeAgent.harnessId ? { harnessId: root.homeDraft.homeAgent.harnessId, modelId: root.homeDraft.homeAgent.modelId } : null }) : undefined}
            onOpenProject={() => void shell.openLocalRepository()}
            repositories={root.workspace.repositories}
            selectedRepositoryId={destination.kind === 'project' ? destination.id : null}
            selectedBotId={destination.kind === 'bot' ? destination.id : null}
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
            onStartBotFlow={composer.promptDestination.sendToBot}
            onStartFreeFlow={home.startFreeFlow}
          />
        )}
        onOpenRepository={() => void shell.openLocalRepository()}
        onOpenGitHub={() => shell.setRepositoryAction('github')}
        onStartFromScratch={() => shell.setRepositoryAction('quick-start')}
        onOpenProfile={() => shell.navigate('profile')}
        bots={
          <>
            <TasksNotice />
            <HomeBots
              tasks={taskState.tasks}
              loaded={taskState.loaded}
              onOpen={(id) => { void ports.lifecycle.openTaskConversation?.(id); }}
              onCreate={createBot ? () => createBot('composer', { agent: null }) : undefined}
            />
          </>
        }
      />
    </section>
  );
}
