import { useCallback } from 'react';
import { useNotificationOpener } from '../../../features/notifications/public.js';
import { CoreRecoveryOverlay } from '../shell/CoreRecoveryOverlay.js';
import { SettingsOverlay, routeForSettingsTab, settingsTabForRoute } from '../../../features/settings/public.js';
import { VoiceErrorGate } from '../../../features/voice/public.js';
import { restartExec } from '../../../platform/tauri/app.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

export function ConsoleOverlayRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { root, shell } = ports;
  const { route, routeState, health, voice } = root;
  const { coreUnavailable, coreRecovering, coreIncompatible } = root;
  const openNotice = useNotificationOpener(root.currentUser?.id ?? null, shell.navigateExplicitly, ports.lifecycle.openTaskConversation);
  const openVoiceSettings = useCallback(() => shell.navigate('perms'), [shell.navigate]);
  return (
    <>
      <SettingsOverlay
        visible={routeState.isSettingsRoute && !coreUnavailable}
        activeTab={settingsTabForRoute(route)}
        route={route}
        onTabChange={(tab) => root.setRouteDirect(routeForSettingsTab(tab))}
        onClose={shell.closeSettings}
        onNavigate={shell.navigate}
        onOpenNotification={(view) => { if (view.action) void openNotice(view.id); }}
      />
      {(coreUnavailable || coreRecovering || coreIncompatible) && (
        <CoreRecoveryOverlay
          state={coreRecovering ? 'recovering' : coreIncompatible ? 'incompatible' : 'unavailable'}
          message={errorMessage(health.core, 'Exec is preparing.')}
          onRestart={restartExec}
          onQuit={shell.confirmQuit}
        />
      )}
      <VoiceErrorGate
        sessionState={voice.status.sessionState}
        error={voice.status.error}
        voiceUnavailable={voice.status.unavailable}
        onRetryVoice={voice.actions.retry}
        onOpenSettings={openVoiceSettings}
      />
    </>
  );
}
