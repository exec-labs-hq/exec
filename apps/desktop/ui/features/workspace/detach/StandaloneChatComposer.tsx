import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react';

import type { ChatWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { getHarnessModels } from '../../../platform/tauri/harness/catalog.js';
import { updateHarnessConversationEngine } from '../../../platform/tauri/harness/conversations.js';
import {
  interruptHarnessSession,
  invokeHarnessCommand,
  resumeHarnessSession,
} from '../../../platform/tauri/harness/sessions.js';
import { showErrorToast } from '../../../components/toast.js';
import { openExecConsole } from '../../../platform/tauri/voice.js';
import {
  HarnessComposer,
  resolveSessionTarget,
  useSubmitHarnessText,
  type SessionTargetRequest,
} from '../../conversations/public.js';

export const CHANGE_AGENT_IN_MAIN_WINDOW = 'To use a different agent or model family, start a new chat in the main window.';

interface StandaloneChatComposerProps {
  tab: ChatWorkspaceTab & { sessionId: string };
  working: boolean;
  setTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  /** A message went out, so an earlier failure to reconnect no longer applies. */
  onSent: () => void;
}

/**
 * The workspace's own prompt box for the one chat a window holds. It is the same composer the
 * console docks, pinned to this conversation: choosing another agent would start a different chat,
 * which belongs to the main window, so that choice is refused with a reason instead.
 */
export function StandaloneChatComposer({ tab, working, setTabs, onSent }: StandaloneChatComposerProps): React.JSX.Element {
  const { sessionId } = tab;
  const ready = useRef<ReturnType<typeof resumeHarnessSession> | null>(null);
  const { submitHarnessText } = useSubmitHarnessText({ setConversationResumeStates: onSent, setWorkspaceTabs: setTabs });

  const ensureSession = useCallback((request: SessionTargetRequest) => {
    const target = resolveSessionTarget(request, {
      conversationId: sessionId, harnessId: tab.harnessId, selectedModelId: tab.selectedModelId,
    });
    if (target.kind === 'create') return Promise.reject(new Error(CHANGE_AGENT_IN_MAIN_WINDOW));
    // One resume serves every send; a failed one is dropped so the next send tries again.
    ready.current ??= resumeHarnessSession(sessionId).catch((error: unknown) => {
      ready.current = null;
      throw error;
    });
    return ready.current;
  }, [sessionId, tab.harnessId, tab.selectedModelId]);

  const handleKeepChatEngineChange = useCallback(async (
    conversationId: string,
    selection: { harnessId: string; modelId: string | null },
  ): Promise<void> => {
    const updated = await updateHarnessConversationEngine(conversationId, selection.harnessId, selection.modelId);
    ready.current = null;
    setTabs((current) => ({
      ...current,
      tabs: current.tabs.map((item) => (
        item.kind === 'chat' && item.sessionId === conversationId
          ? { ...item, harnessId: updated.harnessId, selectedModelId: updated.selectedModelId }
          : item
      )),
    }));
  }, [setTabs]);

  return (
    <div className="shrink-0 px-4 pb-3 sm:px-6">
      <div className="mx-auto flex w-full max-w-[820px] flex-col items-center">
        <HarnessComposer
          layout="docked"
          draftContextId={tab.id}
          activeHarnessId={tab.harnessId}
          activeModelId={tab.selectedModelId}
          activeConversationId={sessionId}
          isWorking={working}
          isUnavailable={false}
          onLoadModels={async (harnessId) => {
            if (!tab.threadId) throw new Error('Choose an active worktree before loading models.');
            return (await getHarnessModels(tab.threadId, harnessId)).models;
          }}
          onEnsureSession={ensureSession}
          onKeepChatEngineChange={handleKeepChatEngineChange}
          onSubmitText={submitHarnessText}
          onModelChange={(selectedModelId) => setTabs((current) => ({
            ...current,
            tabs: current.tabs.map((item) => (item.id === tab.id ? { ...item, selectedModelId } : item)),
          }))}
          onInvokeCommand={async (conversationId, commandId, commandSlash, argumentText) => {
            await invokeHarnessCommand(conversationId, commandId, commandSlash, argumentText);
          }}
          onInterrupt={async (conversationId) => { await interruptHarnessSession(conversationId); }}
          // Settings live in the main window: bring it forward on the agents page.
          onOpenAgentSettings={() => void openExecConsole('settings:agents').catch(() => {
            showErrorToast("Couldn't open agent settings in Exec Console. Try again.", 'standalone:agent-settings');
          })}
        />
      </div>
    </div>
  );
}
