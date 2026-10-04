import { useCallback, useState } from 'react';

import {
  ReviewRequestModal,
  newReviewReportId,
  previousReview,
  reviewPrompt,
  reviewWorkspaceList,
  type ReviewDestination,
  type ReviewRequest,
} from '../../../../features/reviews/public.js';
import {
  launchPromptDeliverable,
  sendTerminalPrompt,
  type useTerminalTabCommands,
} from '../../../../features/terminal/public.js';
import type { useConsoleComposerRuntime } from './useConsoleComposerRuntime.js';
import type { useConsoleRootState } from './useConsoleRootState.js';
import type { useConsoleWorkspaceRuntime } from './useConsoleWorkspaceRuntime.js';

interface ConsoleReviewLauncherInput {
  composer: ReturnType<typeof useConsoleComposerRuntime>;
  root: ReturnType<typeof useConsoleRootState>;
  terminal: ReturnType<typeof useTerminalTabCommands>;
  workspace: ReturnType<typeof useConsoleWorkspaceRuntime>;
}

/** Launches each review as a fresh managed chat or terminal session with one reviewer. */
export function useConsoleReviewLauncher({
  composer,
  root,
  terminal,
  workspace,
}: ConsoleReviewLauncherInput) {
  const [request, setRequest] = useState<ReviewRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openReview = useCallback((next: ReviewRequest): void => {
    setError(null);
    setRequest(next);
  }, []);
  const closeReview = useCallback((): void => {
    if (busy) return;
    setError(null);
    setRequest(null);
  }, [busy]);
  const submitReview = useCallback(async (destination: ReviewDestination): Promise<void> => {
    const thread = workspace.activeThread;
    if (!thread || !request) return;
    setBusy(true);
    setError(null);
    try {
      // Name the plan and the previous review so a re-review re-checks the
      // right findings. Without them the report could land on the wrong card,
      // so a failed lookup stops here rather than guessing.
      const reviews = await reviewWorkspaceList(thread.repositoryId, thread.id);
      const prompt = reviewPrompt({
        reportId: newReviewReportId(new Date()),
        planFolder: reviews.planFolder,
        previousReportId: previousReview(reviews.reports, reviews.planFolder)?.id ?? null,
        reviewer: destination.reviewer,
      });
      if (destination.kind === 'managed') {
        const ready = await composer.startFreshHarnessSession(destination.harnessId, destination.modelId);
        await composer.submitHarnessText(prompt, [], prompt, ready, destination.effort);
        root.setRouteDirect('live');
      } else {
        const agent = {
          id: destination.agentId,
          name: destination.agentName,
          icon: destination.icon,
          acceptsLaunchPrompt: destination.acceptsLaunchPrompt,
        };
        if (agent.acceptsLaunchPrompt && launchPromptDeliverable(prompt)) {
          terminal.openFreshTerminalAgentTab(thread, agent, prompt);
        } else {
          const target = terminal.openFreshTerminalAgentTab(thread, agent);
          await sendTerminalPrompt(target.threadId, target.slotId, agent.name, prompt);
        }
      }
      setRequest(null);
    } catch {
      setError("Couldn't start the review. Try again.");
    } finally {
      setBusy(false);
    }
  }, [composer, request, root, terminal, workspace.activeThread]);

  return {
    openWorktreeReview: (): void => openReview({ scope: 'worktree' }),
    modal: <ReviewRequestModal
      open={request !== null}
      request={request}
      threadId={workspace.activeThread?.id ?? null}
      busy={busy}
      error={error}
      onClose={closeReview}
      onSubmit={(destination) => { void submitReview(destination); }}
    />,
  };
}
