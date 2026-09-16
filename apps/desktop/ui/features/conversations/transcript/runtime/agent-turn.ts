import { errorMessage } from '../../../../platform/tauri/operations.js';
import {
  AGENT_TURN_CEILING_MS,
  AGENT_TURN_IDLE_TIMEOUT_MS,
  UNCONTROLLED_COPY,
} from '../model/agent-turn.js';
import type {
  AgentTurnHandle,
  TurnEnd,
  TurnProgress,
  TurnScope,
  TurnTermination,
} from '../model/agent-turn.js';
import { listenForAgentTurn } from './agent-turn-stream.js';

const DEADLINE_TICK_MS = 5_000;

/** Start a bounded turn whose session is always closed before settlement. */
export async function startAgentTurn(
  scope: TurnScope,
  harnessId: string,
  modelId: string,
  prompt: string,
  onProgress?: (progress: TurnProgress) => void,
): Promise<AgentTurnHandle> {
  const session = await scope.create(harnessId, modelId === 'default' ? null : modelId);
  const sessionId = session.binding.sessionId;
  let settleEnd: (end: TurnEnd) => void = () => undefined;
  const ended = new Promise<TurnEnd>((resolve) => { settleEnd = resolve; });
  const failed = (message: string): TurnEnd => ({ kind: 'failed', message });
  const abandonSession = async (error: unknown): Promise<never> => {
    await scope.close(sessionId).catch(() => undefined);
    throw error instanceof Error ? error : new Error("The agent couldn't start. Try again.");
  };
  const stream = await listenForAgentTurn(sessionId, settleEnd, failed, onProgress).catch(abandonSession);

  let closed: Promise<void> | null = null;
  let isClosed = false;
  const close = (): Promise<void> => {
    if (closed) return closed;
    const attempt = (async () => {
      await scope.close(sessionId);
      isClosed = true;
      stream.stopListening();
    })();
    closed = attempt;
    attempt.catch(() => {
      if (closed === attempt) closed = null;
    });
    return attempt;
  };

  const settled = (async (): Promise<TurnTermination> => {
    let timeoutId = 0;
    let end: TurnEnd;
    try {
      await scope.send(sessionId, prompt);
      const startedAt = Date.now();
      stream.resetIdleDeadline(startedAt);
      end = await Promise.race([
        ended,
        new Promise<TurnEnd>((resolve) => {
          timeoutId = window.setInterval(() => {
            const now = Date.now();
            if (now - stream.lastEventAt() < AGENT_TURN_IDLE_TIMEOUT_MS
              && now - startedAt < AGENT_TURN_CEILING_MS) return;
            resolve(failed('The agent stopped responding.'));
          }, DEADLINE_TICK_MS);
        }),
      ]);
    } catch (error) {
      end = failed(errorMessage(error, "The agent couldn't finish. Try again."));
    } finally {
      window.clearInterval(timeoutId);
    }
    try {
      await close();
    } catch {
      return { kind: 'uncontrolled', message: UNCONTROLLED_COPY };
    }
    return end;
  })();

  return {
    settled,
    isClosed: () => isClosed,
    outputText: stream.outputText,
    stop: async () => {
      try {
        await close();
      } catch {
        throw new Error(UNCONTROLLED_COPY);
      }
      settleEnd({ kind: 'stopped' });
    },
    release: () => {
      stream.stopListening();
      settleEnd(failed(UNCONTROLLED_COPY));
    },
  };
}

/** Run a turn to completion. Rejects with user-facing copy on any failure. */
export async function runAgentTurn(
  scope: TurnScope,
  harnessId: string,
  modelId: string,
  prompt: string,
): Promise<string> {
  const handle = await startAgentTurn(scope, harnessId, modelId, prompt);
  const termination = await handle.settled;
  if (termination.kind === 'failed' || termination.kind === 'uncontrolled') {
    throw new Error(termination.message);
  }
  return handle.outputText();
}
