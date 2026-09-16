/** Final Plan editor terminal-agent delivery ownership.
 * Aiming a plan's prompt at a Terminal agent, and delivering it.
 *
 * A chat turn is mediated: `usePlanBrainstorm` flushes the document, runs a
 * bounded read-only turn, and classifies what came back. A Terminal agent has
 * none of that. It is a program started in this worktree whose only input is
 * the keyboard, so delivery is one message of text and the answer appears in
 * its own terminal.
 *
 * That difference is why the destination lives here rather than in the
 * composer: the page decides where a message goes, and two controls must never
 * both claim the next one.
 */
import { useCallback, useState } from "react";
import { useToast } from "@astryxdesign/core/Toast";
import type { RemotePlan } from '../../model/contracts.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import { planTerminalPrompt } from '../runtime/plan-agent-context.js';
import { errorMessage } from '../../../../platform/tauri/operations.js';

export interface PlanTerminalAgent {
  /** The Terminal agent the next message is aimed at, or null for a chat agent. */
  agent: TerminalPromptAgent | null;
  /** True when a message could be delivered right now. */
  canSend: boolean;
  /** Why the last send did not happen, for the composer to state. */
  error: string | null;
  choose: (agent: TerminalPromptAgent) => void;
  /** Give the next message back to the chat agents. */
  release: () => void;
  /** Deliver one message. Resolves false when nothing was sent. */
  send: (message: string) => Promise<boolean>;
}

export function usePlanTerminalAgent({
  plan,
  planKey,
  onSubmitToTerminalAgent,
}: {
  plan: RemotePlan | null;
  planKey: string;
  onSubmitToTerminalAgent?: (agent: TerminalPromptAgent, text: string) => Promise<void>;
}): PlanTerminalAgent {
  const [agent, setAgent] = useState<TerminalPromptAgent | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Delivering a message opens the agent's terminal, which takes this surface
  // off screen with the notice on it. So a failure is also raised as a toast:
  // the person pressed Send and is owed the outcome wherever they end up.
  const toast = useToast();

  const choose = useCallback((next: TerminalPromptAgent): void => {
    setAgent(next);
    setError(null);
  }, []);

  const release = useCallback((): void => {
    setAgent(null);
    setError(null);
  }, []);

  const send = useCallback(async (message: string): Promise<boolean> => {
    if (!agent || !onSubmitToTerminalAgent || sending) return false;
    setSending(true);
    setError(null);
    try {
      await onSubmitToTerminalAgent(agent, planTerminalPrompt({
        planKey,
        title: plan?.title ?? planKey,
        slug: plan?.slug ?? null,
        message,
      }));
      return true;
    } catch (reason) {
      // The composer keeps the draft. A send that failed must never be the
      // reason the only copy of what someone asked for is gone.
      const message = errorMessage(reason, `${agent.name} couldn't be reached. Try again.`);
      setError(message);
      toast({ body: message, type: "error", uniqueID: `plan:terminal-send:${agent.id}` });
      return false;
    } finally {
      setSending(false);
    }
  }, [agent, onSubmitToTerminalAgent, plan, planKey, sending, toast]);

  return {
    agent,
    canSend: !!agent && !!onSubmitToTerminalAgent && !sending,
    error,
    choose,
    release,
    send,
  };
}
