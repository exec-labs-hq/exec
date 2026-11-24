import { useCallback, useRef } from 'react';
import { showErrorToast } from '../../../components/toast.js';
import type { WorkspaceTab } from '../../../entities/workspace-tab/model/state.js';
import type { TerminalPromptAgent } from '../../terminal/public.js';
import type { ComposerContextItem } from '../composer/context/public.js';
import {
  agentSessionGetSourcePath,
  type AgentSessionSourcePathOutcome,
} from '../../../platform/tauri/harness/agent-sessions.js';

class ForkValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForkValidationError';
  }
}

export interface UseForkContinuationOptions {
  activeRepositoryId: string | null;
  activeThreadId: string | null;
  startNewHarnessChat: (harnessId: string, modelId: string | null, targetThreadId?: string | null) => void;
  setComposerContext: (items: ComposerContextItem[]) => void;
  requestComposerFocus: () => void;
  prefillTerminalAgentPrompt: (agent: TerminalPromptAgent, prompt: string, targetThreadId?: string | null) => Promise<void>;
  notifyError?: (message: string) => void;
}

export interface UseForkContinuationResult {
  forkToManaged: (harnessId: string, displayName: string, sourceTab?: WorkspaceTab | null) => Promise<void>;
  forkToTerminal: (agent: TerminalPromptAgent, sourceTab?: WorkspaceTab | null) => Promise<void>;
}

/**
 * Encapsulates session context resolution and handoff when continuing work in a new
 * managed harness chat tab or terminal agent tab.
 * Synchronously captures thread identity to prevent project drift during async lookup.
 */
export function useForkContinuation({
  activeRepositoryId,
  activeThreadId,
  startNewHarnessChat,
  setComposerContext,
  requestComposerFocus,
  prefillTerminalAgentPrompt,
  notifyError,
}: UseForkContinuationOptions): UseForkContinuationResult {
  const activeScope = useRef({ repositoryId: activeRepositoryId, threadId: activeThreadId });
  activeScope.current = { repositoryId: activeRepositoryId, threadId: activeThreadId };
  const resolveSourceContext = useCallback(
    async (
      sourceTab?: WorkspaceTab | null,
      capturedRepositoryId?: string,
      capturedThreadId?: string | null,
    ): Promise<AgentSessionSourcePathOutcome> => {
      const repositoryId = capturedRepositoryId ?? (activeRepositoryId ?? 'all');
      const threadId = capturedThreadId !== undefined ? capturedThreadId : (activeThreadId ?? null);
      const sessionId = sourceTab?.kind === 'chat' && sourceTab.sessionId ? sourceTab.sessionId : '';

      if (!sessionId) throw new ForkValidationError('The earlier session is unavailable. Open a saved session before forking.');

      // A failed lookup must surface. Falling back to a generic prompt would hand
      // the new agent no history while looking like it worked.
      const outcome = await agentSessionGetSourcePath(repositoryId, sessionId, threadId);
      if (activeScope.current.threadId !== threadId || (activeScope.current.repositoryId ?? 'all') !== repositoryId) {
        throw new ForkValidationError('The active work tree changed. Return to the original work tree and fork again.');
      }
      if (!outcome?.continuationPrompt.trim()) throw new ForkValidationError('The earlier session could not be loaded. Try forking again.');
      return outcome;
    },
    [activeRepositoryId, activeThreadId],
  );

  const forkToManaged = useCallback(
    async (
      harnessId: string,
      displayName: string,
      sourceTab?: WorkspaceTab | null,
    ): Promise<void> => {
      // Synchronously capture thread identity before awaiting native lookup to prevent project drift
      const targetThreadId = activeThreadId ?? null;
      const targetRepositoryId = activeRepositoryId ?? 'all';

      try {
        const outcome = await resolveSourceContext(sourceTab, targetRepositoryId, targetThreadId);
        startNewHarnessChat(harnessId, null, targetThreadId);

        const title = outcome.title || sourceTab?.title || displayName;
        const continuationPrompt = outcome.continuationPrompt;

        const contextItem: ComposerContextItem = {
          id: `continuation:${crypto.randomUUID()}`,
          label: `Session: ${title}`,
          detail: outcome?.sourcePath || `Continue from ${displayName} session`,
          text: continuationPrompt,
        };

        setComposerContext([contextItem]);
        requestComposerFocus();
      } catch (error) {
        const message = error instanceof ForkValidationError
          ? error.message
          : 'Could not load the earlier session, so nothing was forked.';
        notifyError?.(message);
        showErrorToast(message, 'fork:managed');
      }
    },
    [
      activeRepositoryId,
      activeThreadId,
      resolveSourceContext,
      startNewHarnessChat,
      setComposerContext,
      requestComposerFocus,
      notifyError,
    ],
  );

  const forkToTerminal = useCallback(
    async (
      agent: TerminalPromptAgent,
      sourceTab?: WorkspaceTab | null,
    ): Promise<void> => {
      const targetThreadId = activeThreadId ?? null;
      const targetRepositoryId = activeRepositoryId ?? 'all';

      let outcome: AgentSessionSourcePathOutcome;
      try {
        outcome = await resolveSourceContext(sourceTab, targetRepositoryId, targetThreadId);
      } catch (error) {
        const message = error instanceof ForkValidationError
          ? error.message
          : 'Could not load the earlier session, so nothing was forked.';
        notifyError?.(message);
        showErrorToast(message, 'fork:terminal');
        return;
      }

      try {
        await prefillTerminalAgentPrompt(agent, outcome.continuationPrompt, targetThreadId);
      } catch {
        const label = agent?.name ? `${agent.name} terminal` : 'terminal agent';
        const message = `Couldn't start ${label}. Try again.`;
        notifyError?.(message);
        showErrorToast(message, 'fork:terminal');
      }
    },
    [
      activeRepositoryId,
      activeThreadId,
      resolveSourceContext,
      prefillTerminalAgentPrompt,
      notifyError,
    ],
  );

  return {
    forkToManaged,
    forkToTerminal,
  };
}
