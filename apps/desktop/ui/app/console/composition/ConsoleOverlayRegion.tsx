import { useNotificationOpener } from '../../../features/notifications/public.js';
import { CoreRecoveryOverlay } from '../shell/CoreRecoveryOverlay.js';
import { SettingsOverlay, routeForSettingsTab, settingsTabForRoute } from '../../../features/settings/public.js';
import { UsageModalHost } from '../../../features/usage/public.js';
import { VoiceErrorGate } from '../../../features/voice/public.js';
import { restartExec } from '../../../platform/tauri/app.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

export function ConsoleOverlayRegion({ ports }: { ports: ConsoleCompositionPorts }): React.JSX.Element {
  const { root, shell } = ports;
  const { route, routeState, usage, health, voice } = root;
  const { coreUnavailable, coreRecovering, coreIncompatible } = root;
  const openNotice = useNotificationOpener(root.currentUser?.id ?? null, shell.navigate);
  return (
    <>
      <SettingsOverlay
        visible={routeState.isSettingsRoute && !coreUnavailable}
        activeTab={settingsTabForRoute(route)}
        route={route}
        onTabChange={(tab) => root.setRouteDirect(routeForSettingsTab(tab))}
        usage={{
          period: usage.period,
          onPeriodChange: usage.setPeriod,
          metric: usage.metric,
          onMetricChange: usage.setMetric,
          overview: usage.overview,
          onProjectSelect: usage.openProject,
          loading: usage.awaitingCurrentPeriod || usage.loading,
          error: usage.error,
          hasData: usage.hasData,
          onRetry: usage.refresh,
        }}
        onClose={shell.closeSettings}
        onNavigate={shell.navigate}
        onOpenNotification={(view) => { if (view.action) void openNotice(view.id); }}
      />
      <UsageModalHost
        scope={usage.scope}
        onCloseScope={usage.closeUsage}
        period={usage.period}
        onPeriodChange={usage.setPeriod}
        metric={usage.metric}
        onMetricChange={usage.setMetric}
        overview={usage.modalOverview}
        awaitingCurrentPeriod={usage.awaitingCurrentPeriod}
        loading={usage.loading}
        error={usage.error}
        hasData={usage.hasData}
        onProjectSelect={usage.openProject}
        onRetry={usage.refresh}
        onNavigateToFullUsage={() => shell.navigate('settings:usage')}
      />
      {(coreUnavailable || coreRecovering || coreIncompatible) && (
        <CoreRecoveryOverlay
          state={coreRecovering ? 'recovering' : coreIncompatible ? 'incompatible' : 'unavailable'}
          message={errorMessage(health.core, 'Exec is preparing.')}
          onRetry={root.restartedCore}
          onRestart={restartExec}
          onQuit={shell.confirmQuit}
        />
      )}
      <VoiceErrorGate
        sessionState={voice.status.sessionState}
        error={voice.status.error}
        voiceUnavailable={voice.status.unavailable}
        onRetryVoice={() => void voice.actions.retry()}
        onOpenSettings={() => shell.navigate('perms')}
      />
    </>
  );
}
