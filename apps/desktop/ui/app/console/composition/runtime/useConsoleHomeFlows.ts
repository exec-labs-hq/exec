import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import { recordRepositoryUserNavigation } from '../../../../platform/tauri/projects/navigation.js';
import { createHarnessSession, sendHarnessText } from '../../../../platform/tauri/harness/sessions.js';
import { errorMessage } from '../../../../platform/tauri/operations.js';
import { isServiceError } from '../../../../platform/tauri/client.js';
import type { ComposerSwarmChoice, PromptPastedTextAttachment } from '../../../../features/conversations/public.js';
import type { useHomeDraft } from '../../../../features/home/public.js';
import {
  canLaunchTerminalPrompt,
  confirmTerminalLaunch,
  isManagedTerminalId,
  sendTerminalPrompt,
  TerminalPromptNotSent,
  type TerminalPromptAgent,
  type useTerminalTabCommands,
} from '../../../../features/terminal/public.js';
import type { useWorkspaceTabsRuntime } from '../../../../features/workspace/public.js';
import type { Thread, Workspace } from '../../../../entities/workspace/model/workspace.js';
import { createUntitledChat, nameChatFromFirstMessage } from '../../../../entities/workspace-tab/model/chat-tabs.js';
import type { WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
type ReadyByConversation = MutableRefObject<Record<string, Awaited<ReturnType<typeof createHarnessSession>>>>;
type WorkspaceRuntime = ReturnType<typeof useWorkspaceTabsRuntime>;
type TerminalTabs = ReturnType<typeof useTerminalTabCommands>;

interface ConsoleHomeFlowsInput {
  userId: string | null;
  navigationKey: string;
  feedback: {
    busy: boolean;
    setBusy: Dispatch<SetStateAction<boolean>>;
    setError: Dispatch<SetStateAction<string | null>>;
  };
  home: Pick<ReturnType<typeof useHomeDraft>, 'seedPendingComposerDraft'>;
  navigation: Pick<WorkspaceRuntime, 'openThreadWorkspace'> & {
    resolveRepositoryWorktree: (repositoryId: string, title?: string, signal?: AbortSignal) => Promise<Thread | null>;
  };
  readyByConversation: ReadyByConversation;
  tabs: { setCurrent: Dispatch<SetStateAction<WorkspaceTabsState>> };
  terminal: Pick<TerminalTabs, 'openFreshTerminalAgentTab'>;
  workspace: { setValue: Dispatch<SetStateAction<Workspace>> };
}

/** Home starts work only after a submit, preserving the chosen destination. */
export function useConsoleHomeFlows({
  userId,
  navigationKey,
  feedback,
  home,
  navigation,
  readyByConversation,
  tabs,
  terminal,
  workspace,
}: ConsoleHomeFlowsInput) {
  const active = useRef<symbol | null>(null);
  const pending = useRef<{
    key: string; requestId: string; controller: AbortController; thread?: Thread; ready?: Awaited<ReturnType<typeof createHarnessSession>>;
    terminal?: { threadId: string; slotId: string };
  } | null>(null);
  const scope = useRef({ userId });
  const origin = useRef({ key: navigationKey, revision: 0 });
  const mounted = useRef(true);
  if (scope.current.userId !== userId) scope.current = { userId };
  if (origin.current.key !== navigationKey) origin.current = { key: navigationKey, revision: origin.current.revision + 1 };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => () => {
    pending.current?.controller.abort();
    active.current = null; pending.current = null;
    if (mounted.current) feedback.setBusy(false);
  }, [userId, navigationKey, feedback.setBusy]);
  const destination = async (key: string, repositoryId: string, title: string, current: () => boolean) => {
    if (pending.current?.key !== key) {
      pending.current?.controller.abort(); pending.current = { key, requestId: crypto.randomUUID(), controller: new AbortController() };
    }
    const request = pending.current;
    request.thread ??= (await navigation.resolveRepositoryWorktree(repositoryId, title, request.controller.signal)) ?? undefined;
    if (!current()) return null;
    if (request.thread) workspace.setValue(current => ({
      ...current,
      threads: current.threads.some(item => item.id === request.thread!.id)
        ? current.threads : [request.thread!, ...current.threads],
    }));
    return request;
  };
  const startFreeFlow = async (
    repositoryId: string,
    prompt: string,
    agent: { harnessId: string; modelId: string | null } | null,
    pastedText: readonly PromptPastedTextAttachment[] = [],
    displayText: string = prompt,
    planningIntent?: string,
    swarm?: ComposerSwarmChoice,
  ): Promise<boolean> => {
    const outcome = prompt.trim();
    const displayOutcome = displayText.trim();
    if ((!outcome && pastedText.length === 0) || !displayOutcome || feedback.busy || active.current) return false;
    const token = Symbol(); active.current = token;
    feedback.setBusy(true);
    feedback.setError(null);
    const account = scope.current;
    const view = origin.current;
    const current = () => mounted.current && scope.current === account && origin.current === view;
    try {
      const request = await destination(JSON.stringify([repositoryId, outcome, agent, pastedText, displayOutcome, planningIntent]), repositoryId, displayOutcome, current);
      if (!request || !current()) return false;
      const thread = request.thread;
      if (!thread) return false;
      await recordRepositoryUserNavigation(repositoryId, thread.id);
      if (!current()) return false;
      if (!agent) {
        navigation.openThreadWorkspace(thread.id, false);
        const chat = createUntitledChat(thread.id);
        tabs.setCurrent(current => ({ tabs: [...current.tabs, chat], activeId: chat.id }));
        home.seedPendingComposerDraft(outcome, pastedText);
        pending.current = null;
        return true;
      }
      const ready = request.ready ?? await createHarnessSession(
        thread.id,
        agent.harnessId,
        agent.modelId,
        planningIntent,
        { requestId: request.requestId },
      );
      if (!current()) return false;
      request.ready = ready;
      readyByConversation.current[ready.binding.sessionId] = ready;
      await swarm?.applyToSession(ready.binding.sessionId);
      if (!current()) return false;
      await sendHarnessText(ready.binding.sessionId, outcome, pastedText, displayOutcome, undefined, undefined, { requestId: request.requestId });
      if (!current()) return false;
      swarm?.onSessionAccepted?.(ready.binding.sessionId);
      navigation.openThreadWorkspace(thread.id, false, {
        id: ready.binding.sessionId,
        harnessId: ready.binding.harnessId,
        modelId: ready.binding.modelId,
      });
      tabs.setCurrent((current) => nameChatFromFirstMessage(current, ready.binding.sessionId, displayOutcome, pastedText));
      pending.current = null;
      return true;
    } catch (error) {
      const saved = pending.current;
      if (current() && isServiceError(error) && error.code === 'send_delivery_unconfirmed' && saved?.thread && saved.ready) {
        navigation.openThreadWorkspace(saved.thread.id, false, {
          id: saved.ready.binding.sessionId, harnessId: saved.ready.binding.harnessId, modelId: saved.ready.binding.modelId,
        });
        feedback.setError('Your message is saved. Check this chat before sending it again.');
        return false;
      }
      if (current() && !(error instanceof Error && error.name === 'cancelled')) feedback.setError(errorMessage(error));
      return false;
    } finally {
      if (active.current === token) { active.current = null; feedback.setBusy(false); }
    }
  };

  const startTerminalAgentFlow = async (
    repositoryId: string,
    agent: TerminalPromptAgent,
    prompt: string,
  ): Promise<boolean> => {
    const outcome = prompt.trim();
    if (!outcome || feedback.busy || active.current) return false;
    const token = Symbol(); active.current = token;
    feedback.setBusy(true);
    feedback.setError(null);
    const account = scope.current;
    const view = origin.current;
    const currentAccount = () => mounted.current && scope.current === account;
    const current = () => currentAccount() && origin.current === view;
    let acceptedViewKey: string | null = null;
    const atDestination = () => currentAccount() && (origin.current === view
      || (origin.current.revision === view.revision + 1 && origin.current.key === acceptedViewKey));
    try {
      const request = await destination(JSON.stringify([repositoryId, outcome, agent]), repositoryId, outcome, current);
      if (!request || !current()) return false;
      const thread = request.thread;
      if (!thread) return false;
      await recordRepositoryUserNavigation(repositoryId, thread.id);
      if (!current()) return false;
      acceptedViewKey = JSON.stringify(['live', thread.id]);
      navigation.openThreadWorkspace(thread.id, false);
      const managed = isManagedTerminalId(agent.id);
      if (canLaunchTerminalPrompt(agent, outcome)) {
        request.terminal ??= terminal.openFreshTerminalAgentTab(thread, agent, outcome);
        if (managed) await confirmTerminalLaunch(request.terminal.threadId, request.terminal.slotId, agent.name);
      } else {
        request.terminal ??= terminal.openFreshTerminalAgentTab(thread, agent);
        if (managed) {
          if (atDestination()) feedback.setError(new TerminalPromptNotSent(agent.name).message);
          return false;
        }
        await sendTerminalPrompt(request.terminal.threadId, request.terminal.slotId, agent.name, outcome);
        if (!atDestination()) return false;
      }
      pending.current = null;
      return true;
    } catch (error) {
      if (atDestination() && !(error instanceof Error && error.name === 'cancelled')) feedback.setError(errorMessage(error));
      return false;
    } finally {
      if (active.current === token) { active.current = null; feedback.setBusy(false); }
    }
  };

  return { startFreeFlow, startTerminalAgentFlow };
}
