import { useClerk, useUser } from '@clerk/react';
import { useEffect, useRef, useState } from 'react';

import type { HarnessConversationSnapshot } from '../../../../entities/harness/model/conversation.js';
import type { createHarnessSession } from '../../../../platform/tauri/harness/sessions.js';
import { useUsageReport } from '../../../../features/usage/public.js';
import { useVoiceRuntime } from '../../../../features/voice/public.js';
import { useHarnessStorageHealth } from '../../../../features/conversations/public.js';
import { useTaskState } from '../../../../features/tasks/public.js';
import { useHomeDraft } from '../../../../features/home/public.js';
import { useServiceHealth } from '../../../../components/hooks/index.js';
import { useThemeMode } from '../../../../components/AppTheme.js';
import { useCadence } from '../../../../features/plans/public.js';
import { useOrchestration } from '../../../../features/orchestration/public.js';
import { getInitialWorkspace } from '../../model/workspace.js';
import { PAGES } from '../../model/pages.js';
import { selectConsoleRoute } from '../../model/route.js';

/** Root-only state is kept as small assembly ports; feature hooks remain owners. */
export function useConsoleRootState() {
  const { openUserProfile } = useClerk();
  const { user: currentUser } = useUser();
  const { mode: themeMode, toggle: toggleTheme } = useThemeMode();
  const [route, setRouteDirect] = useState('home');
  const routeState = selectConsoleRoute(route, PAGES);
  const usage = useUsageReport({ isSettingsUsageRoute: routeState.isSettingsUsageRoute });
  const cadence = useCadence();
  const [workspace, setWorkspace] = useState(getInitialWorkspace);
  const [repositoryDeleteTargetId, setRepositoryDeleteTargetId] = useState<string | null>(null);
  const [changesVersion, setChangesVersion] = useState(0);
  const [filesVersion, setFilesVersion] = useState(0);
  const { runsByThread: orchestrationRunsByThread } = useOrchestration();
  const [planWorkWake, setPlanWorkWake] = useState(0);
  const [planBaseDrift, setPlanBaseDrift] = useState<{
    threadId: string;
    plannedCommit: string;
    currentCommit: string;
  } | null>(null);
  useEffect(() => {
    if (route !== 'live') setPlanBaseDrift(null);
  }, [route]);
  const [restoredConversationSnapshots, setRestoredConversationSnapshots] = useState<Record<string, HarnessConversationSnapshot>>({});
  const [harnessConversationStates, setHarnessConversationStates] = useState<Record<string, string>>({});
  const [conversationResumeStates, setConversationResumeStates] = useState<Record<string, 'resuming' | 'failed'>>({});
  const harnessReadyByConversation = useRef<Record<string, Awaited<ReturnType<typeof createHarnessSession>>>>({});
  const pendingHarnessResumeByConversation = useRef<Record<string, Promise<Awaited<ReturnType<typeof createHarnessSession>>> | undefined>>({});
  const pendingManagedWarmConversationId = useRef<string | null>(null);
  const cancelPendingManagedWarm = useRef<(() => void) | null>(null);
  const taskPendingReadyRef = useRef<Awaited<ReturnType<typeof createHarnessSession>> | null>(null);
  const resumedConversationIds = useRef(new Set<string>());
  const pendingWorkerConversationRef = useRef<{ threadId: string; conversationId: string } | null>(null);
  const homeDraft = useHomeDraft();
  const { health, refresh, restartCore } = useServiceHealth();
  const voiceInputEnabled = health.audio !== undefined;
  const coreUnavailable = health.core?.state === 'unavailable';
  const coreRecovering = health.core?.state === 'recovering';
  const coreIncompatible = health.core?.state === 'incompatible';
  const [conversationSyncFailed, setConversationSyncFailed] = useState(false);
  const [conversationRetry, setConversationRetry] = useState(0);
  const voice = useVoiceRuntime({
    onLiveSession: () => setRouteDirect((currentRoute) => (
      currentRoute === 'home' ? 'live' : currentRoute
    )),
  });
  const storageHealth = useHarnessStorageHealth();
  const taskRuntimeState = useTaskState();

  return {
    cadence,
    cancelPendingManagedWarm,
    changesVersion,
    conversationResumeStates,
    conversationRetry,
    conversationSyncFailed,
    coreIncompatible,
    coreRecovering,
    coreUnavailable,
    currentUser,
    filesVersion,
    harnessConversationStates,
    harnessReadyByConversation,
    health,
    homeDraft,
    openUserProfile,
    orchestrationRunsByThread,
    pendingHarnessResumeByConversation,
    pendingManagedWarmConversationId,
    pendingWorkerConversationRef,
    planBaseDrift,
    planWorkWake,
    refresh,
    repositoryDeleteTargetId,
    restartedCore: restartCore,
    restoredConversationSnapshots,
    resumedConversationIds,
    route,
    routeState,
    setChangesVersion,
    setConversationResumeStates,
    setConversationRetry,
    setConversationSyncFailed,
    setFilesVersion,
    setHarnessConversationStates,
    setPlanBaseDrift,
    setPlanWorkWake,
    setRepositoryDeleteTargetId,
    setRestoredConversationSnapshots,
    setRouteDirect,
    setWorkspace,
    storageHealth,
    setTaskState: taskRuntimeState.setTaskState,
    taskPendingReadyRef,
    taskRuntimeState,
    themeMode,
    toggleTheme,
    usage,
    voice,
    voiceInputEnabled,
    workspace,
  };
}
