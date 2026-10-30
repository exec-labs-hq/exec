import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import { startCreateThreadWorktree } from '../../../../platform/tauri/projects/starts.js';
import { createHarnessSession, sendHarnessText } from '../../../../platform/tauri/harness/sessions.js';
import { errorMessage } from '../../../../platform/tauri/operations.js';
import type { PromptPastedTextAttachment } from '../../../../features/conversations/public.js';
import type { useHomeDraft } from '../../../../features/home/public.js';
import type { useRepositoryOperation } from '../../../../features/projects/public.js';
import {
  launchPromptDeliverable,
  sendTerminalPrompt,
  type TerminalPromptAgent,
  type useTerminalTabCommands,
} from '../../../../features/terminal/public.js';
import type { useWorkspaceTabsRuntime } from '../../../../features/workspace/public.js';
import type { Workspace } from '../../../../entities/workspace/model/workspace.js';
import { worktreeNameFromPrompt } from '../../../../entities/workspace/model/worktree-name.js';
import { nameChatFromFirstMessage } from '../../../../entities/workspace-tab/model/chat-tabs.js';
import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { createHarnessSession as CreateHarnessSession } from '../../../../platform/tauri/harness/sessions.js';

type ReadyByConversation = MutableRefObject<Record<string, Awaited<ReturnType<typeof CreateHarnessSession>>>>;
type WorkspaceRuntime = ReturnType<typeof useWorkspaceTabsRuntime>;
type TerminalTabs = ReturnType<typeof useTerminalTabCommands>;

interface ConsoleHomeFlowsInput {
  feedback: {
    busy: boolean;
    setBusy: Dispatch<SetStateAction<boolean>>;
    setError: Dispatch<SetStateAction<string | null>>;
  };
  home: Pick<ReturnType<typeof useHomeDraft>, 'seedPendingComposerDraft'>;
  navigation: Pick<WorkspaceRuntime, 'openThreadWorkspace'>;
  operations: Pick<ReturnType<typeof useRepositoryOperation>, 'runOperation'>;
  readyByConversation: ReadyByConversation;
  tabs: { setCurrent: Dispatch<SetStateAction<WorkspaceTabsState>> };
  terminal: Pick<TerminalTabs, 'openTerminalAgentTab'>;
  workspace: { setValue: Dispatch<SetStateAction<Workspace>> };
}

/** Home starts work only after a submit, preserving the chosen destination. */
export function useConsoleHomeFlows({
  feedback,
  home,
  navigation,
  operations,
  readyByConversation,
  tabs,
  terminal,
  workspace,
}: ConsoleHomeFlowsInput) {
  const startFreeFlow = async (
    repositoryId: string,
    prompt: string,
    agent: { harnessId: string; modelId: string | null } | null,
    pastedText: readonly PromptPastedTextAttachment[] = [],
    displayText: string = prompt,
    planningIntent?: string,
  ): Promise<void> => {
    const outcome = prompt.trim();
    const displayOutcome = displayText.trim();
    if ((!outcome && pastedText.length === 0) || !displayOutcome || feedback.busy) return;
    feedback.setBusy(true);
    feedback.setError(null);
    try {
      const thread = await operations.runOperation(await startCreateThreadWorktree(repositoryId, worktreeNameFromPrompt(displayOutcome, pastedText)));
      workspace.setValue((current) => ({ ...current, threads: [thread, ...current.threads] }));
      if (!agent) {
        home.seedPendingComposerDraft(outcome, pastedText);
        navigation.openThreadWorkspace(thread.id, true);
        return;
      }
      const ready = await createHarnessSession(
        thread.id,
        agent.harnessId,
        agent.modelId,
        planningIntent,
      );
      readyByConversation.current[ready.binding.sessionId] = ready;
      await sendHarnessText(ready.binding.sessionId, outcome, pastedText, displayOutcome);
      navigation.openThreadWorkspace(thread.id, true, {
        id: ready.binding.sessionId,
        harnessId: ready.binding.harnessId,
        modelId: ready.binding.modelId,
      });
      tabs.setCurrent((current) => nameChatFromFirstMessage(current, ready.binding.sessionId, displayOutcome, pastedText));
    } catch (error) {
      if (!(error instanceof Error && error.name === 'cancelled')) feedback.setError(errorMessage(error));
    } finally {
      feedback.setBusy(false);
    }
  };

  const startTerminalAgentFlow = async (
    repositoryId: string,
    agent: TerminalPromptAgent,
    prompt: string,
  ): Promise<void> => {
    const outcome = prompt.trim();
    if (!outcome || feedback.busy) return;
    feedback.setBusy(true);
    feedback.setError(null);
    try {
      const thread = await operations.runOperation(await startCreateThreadWorktree(repositoryId, worktreeNameFromPrompt(outcome)));
      workspace.setValue((current) => ({ ...current, threads: [thread, ...current.threads] }));
      navigation.openThreadWorkspace(thread.id, true);
      if (agent.acceptsLaunchPrompt && launchPromptDeliverable(outcome)) {
        terminal.openTerminalAgentTab(thread, agent, outcome);
        return;
      }
      const target = terminal.openTerminalAgentTab(thread, agent);
      await sendTerminalPrompt(target.threadId, target.slotId, agent.name, outcome);
    } catch (error) {
      if (!(error instanceof Error && error.name === 'cancelled')) feedback.setError(errorMessage(error));
    } finally {
      feedback.setBusy(false);
    }
  };

  return { startFreeFlow, startTerminalAgentFlow };
}
