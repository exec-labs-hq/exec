import { useRef, useState } from 'react';

import type { HarnessConversationSnapshot } from '../../../../entities/harness/model/conversation.js';
import { useAppUser } from '../../../../platform/auth/useAppUser.js';
import { useClerkAccountProfile } from '../../../../platform/clerk/clerk-account-ui.js';
import { useLatchedOssMode } from '../../../../platform/oss/oss-mode.js';
import type { createHarnessSession } from '../../../../platform/tauri/harness/sessions.js';
import { spokenRepliesEnabled } from '../../../../platform/tauri/voice-settings.js';
import { useVoiceRuntime } from '../../../../features/voice/public.js';
import { useHarnessStorageHealth } from '../../../../features/conversations/public.js';
import { useTaskState } from '../../../../features/tasks/public.js';
import { useHomeDraft } from '../../../../features/home/public.js';
import { useServiceHealth } from '../../../../components/hooks/index.js';
import { useThemeMode } from '../../../../components/AppTheme.js';
import { useOrchestration } from '../../../../features/orchestration/public.js';
import { getInitialWorkspace } from '../../model/workspace.js';
import { PAGES } from '../../model/pages.js';
import { selectConsoleRoute } from '../../model/route.js';

const NOOP_OPEN_USER_PROFILE = async (): Promise<void> => undefined;

/** Root-only state is kept as small assembly ports; feature hooks remain owners. */
export function useConsoleRootState() {
  // Latched: the Clerk profile hook is called on every render of this instance or on none of them.
  const oss = useLatchedOssMode();
  const { openUserProfile } = oss ? { openUserProfile: NOOP_OPEN_USER_PROFILE } : useClerkAccountProfile();
  const { user: currentUser } = useAppUser();
  const { mode: themeMode, toggle: toggleTheme } = useThemeMode();
  const [route, setRouteDirect] = useState('home');
  const routeState = selectConsoleRoute(route, PAGES);

  const [workspace, setWorkspace] = useState(getInitialWorkspace);
  const [repositoryDeleteTargetId, setRepositoryDeleteTargetId] = useState<string | null>(null);
  const [changesVersion, setChangesVersion] = useState(0);
  const [filesVersion, setFilesVersion] = useState(0);
  const { runsByThread: orchestrationRunsByThread } = useOrchestration();
  const [restoredConversationSnapshots, setRestoredConversationSnapshots] = useState<Record<string, HarnessConversationSnapshot>>({});
  const [harnessConversationStates, setHarnessConversationStates] = useState<Record<string, string>>({});
  const [conversationResumeStates, setConversationResumeStates] = useState<Record<string, 'resuming' | 'failed'>>({});
  const harnessReadyByConversation = useRef<Record<string, Awaited<ReturnType<typeof createHarnessSession>>>>({});
  const pendingHarnessResumeByConversation = useRef<Record<string, Promise<Awaited<ReturnType<typeof createHarnessSession>>> | undefined>>({});
  const pendingManagedWarmConversationId = useRef<string | null>(null);
  const cancelPendingManagedWarm = useRef<(() => void) | null>(null);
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
    // Dictation types into a chat, so leaving Home shows where the words go. A spoken call keeps the
    // person where they are: the Task or chat it works in opens when the work starts.
    onLiveSession: () => {
      if (spokenRepliesEnabled()) return;
      setRouteDirect((currentRoute) => (currentRoute === 'home' ? 'live' : currentRoute));
    },
  });
  const storageHealth = useHarnessStorageHealth();
  const taskRuntimeState = useTaskState();

  return {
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
    setRepositoryDeleteTargetId,
    setRestoredConversationSnapshots,
    setRouteDirect,
    setWorkspace,
    storageHealth,
    setTaskState: taskRuntimeState.setTaskState,
    taskRuntimeState,
    themeMode,
    toggleTheme,
    voice,
    voiceInputEnabled,
    workspace,
  };
}
