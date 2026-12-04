import { useCallback, useRef } from 'react';
import { useNotificationOpener } from '../../../features/notifications/public.js';
import { CoreRecoveryOverlay } from '../shell/CoreRecoveryOverlay.js';
import { routeForOssProviderKey, SettingsOverlay, settingsTabForRoute } from '../../../features/settings/public.js';
import { DictationSidebarDock, VoiceCallPillContainer, VoiceErrorGate, readEffectiveAgent } from '../../../features/voice/public.js';
import { useBotCreation } from '../../../features/tasks/public.js';
import { useOnboardingActive, useVoiceUnlocked } from '../../../features/onboarding/public.js';
import { restartExec } from '../../../platform/tauri/app.js';
import { isOssMode } from '../../../platform/oss/oss-mode.js';
import { ossProvidersGet } from '../../../platform/oss/oss-providers.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import { openExecConsole } from '../../../platform/tauri/voice.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

export function ConsoleOverlayRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const createBot = useBotCreation();
  // The tour draws its own pictures of the voice overlays; the corner launcher waits until it ends.
  const onboarding = useOnboardingActive();
  const voiceUnlocked = typeof useVoiceUnlocked === 'function' ? useVoiceUnlocked() : true;
  const { root, shell } = ports;
  const { route, routeState, health, voice } = root;
  const { coreUnavailable, coreRecovering, coreIncompatible } = root;
  const openNotice = useNotificationOpener(root.currentUser?.id ?? null, shell.navigateExplicitly, ports.lifecycle.openTaskConversation);
  const dismissVoiceError = voice.actions.dismissError;
  const openVoiceSettings = useCallback(() => {
    dismissVoiceError();
    shell.navigate('perms');
  }, [dismissVoiceError, shell.navigate]);
  const openOpenRouterKey = useCallback(() => {
    dismissVoiceError();
    void openExecConsole().catch(() => undefined);
    shell.navigate(routeForOssProviderKey('openrouter'));
  }, [dismissVoiceError, shell.navigate]);
  const openGeneralSettings = useCallback(() => {
    dismissVoiceError();
    void openExecConsole().catch(() => undefined);
    shell.navigate(routeForOssProviderKey('gemini'));
  }, [dismissVoiceError, shell.navigate]);
  const startVoice = voice.actions.start;
  const errorKindRef = useRef<string | null>(voice.status.error?.kind ?? null);
  errorKindRef.current = voice.status.error?.kind ?? null;
  const startFromLauncher = useCallback(async () => {
    try {
      return await startVoice();
    } catch (reason) {
      const unconfigured =
        errorKindRef.current === 'voice_not_configured'
        || (isOssMode() && (await ossProvidersGet().catch(() => null))?.gemini.configured === false);
      if (!unconfigured) {
        void openExecConsole().catch(() => undefined);
      }
      throw reason;
    }
  }, [startVoice]);
  return (
    <>
      <SettingsOverlay
        visible={routeState.isSettingsRoute && !coreUnavailable}
        activeTab={settingsTabForRoute(route)}
        userId={root.currentUser?.id ?? null}
        route={route}
        onClose={shell.closeSettings}
        onNavigate={shell.navigate}
        onOpenNotification={(view) => { if (view.action) void openNotice(view.id); }}
      />
      {(coreUnavailable || coreRecovering || coreIncompatible) && (
        <CoreRecoveryOverlay
          state={coreRecovering ? 'recovering' : coreIncompatible ? 'incompatible' : 'unavailable'}
          message={coreUnavailable ? 'Restart Exec to continue.' : errorMessage(health.core, 'Exec is preparing.')}
          onRestart={restartExec}
          onQuit={shell.confirmQuit}
        />
      )}
      <VoiceErrorGate
        sessionState={voice.status.sessionState}
        error={onboarding && (voice.status.error?.kind === 'microphone_permission' || voice.status.error?.kind === 'dictation_failed') ? null : voice.status.error}
        endFailed={voice.status.error?.kind === 'voice_end_failed'}
        onEnd={voice.actions.end}
        voiceUnavailable={voice.status.unavailable}
        onRetryVoice={voice.actions.retry}
        onOpenSettings={openVoiceSettings}
        onOpenOpenRouterKey={openOpenRouterKey}
        onDismiss={voice.actions.dismissError}
      />
      <VoiceCallPillContainer
        onCreateBot={createBot ? () => {
          if (routeState.isSettingsRoute) shell.closeSettings();
          const selected = readEffectiveAgent().agent;
          createBot('voice', { agent: selected?.kind === 'terminal' ? null : selected });
        } : undefined}
        accountId={root.currentUser?.id ?? null}
        callSessionId={voice.status.liveSessionId}
        personalRevision={JSON.stringify(root.taskRuntimeState.taskState.tasks.filter(task => task.purpose === 'personal').map(task => [task.conversationId, task.title, task.appearance, task.archivedAt]))}
        sessionState={voice.status.sessionState}
        muted={voice.status.muted}
        errorKind={voice.status.error?.kind ?? null}
        error={voice.status.error}
        onRetryVoice={() => void voice.actions.retryCall()}
        onDismissError={voice.actions.dismissError}
        onOpenPermissions={openVoiceSettings}
        onOpenGeneralSettings={openGeneralSettings}
        destination={ports.composer.voiceDestination.destination}
        sessionAgent={ports.composer.voiceDestination.sessionAgent}
        projects={ports.composer.voiceDestination.projects}
        open={ports.composer.voiceDestination.open}
        openChatAgent={ports.composer.voiceDestination.openChatAgent}
        agentPick={ports.composer.voiceDestination.agentPick}
        tasksAgent={ports.composer.voiceDestination.tasksAgent}
        lesson={ports.composer.lesson.progress}
        sidebarOpen={ports.workspace?.sidebarOpen ?? true}
        {...(ports.workspace ? { onExpandSidebar: () => ports.workspace.showSidePanel('left', true) } : {})}
        overlayCovered={Boolean(onboarding || coreUnavailable || coreRecovering || coreIncompatible)}
        onStopLesson={ports.composer.lesson.stop}
        onChooseDestination={ports.composer.voiceDestination.chooseDestination}
        onChooseAgent={ports.composer.voiceDestination.pickAgent}
        loadModels={ports.composer.voiceDestination.loadModels}
        onOpenConsole={ports.composer.voiceDestination.openRequest}
        onMuteChange={voice.actions.setMuted}
        onEnd={voice.actions.end}
        companionEnabled={voiceUnlocked && !onboarding}
        launcherAvailable={voiceUnlocked && !onboarding && voice.status.sessionState === 'idle' && root.voiceInputEnabled && !coreUnavailable && !coreRecovering && !coreIncompatible && !voice.status.unavailable}
        onStart={startFromLauncher}
      />
      <DictationSidebarDock sidebarOpen={ports.workspace?.sidebarOpen ?? true} />
    </>
  );
}
