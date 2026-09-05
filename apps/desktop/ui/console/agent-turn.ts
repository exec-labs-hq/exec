/**
 * One bounded harness turn owned by a plan or open document.
 *
 * Plan turns run in the registered repository under the enforced read-only
 * policy and return text for the renderer-owned digest-guarded write path.
 * Document turns use their separate native document boundary.
 *
 * What a turn is bound to - a plan, or the thread that owns a document - is the
 * caller's `TurnScope`. Everything else here is the same for both, and must
 * stay that way: the ordering between closing a session and reporting how it
 * ended is subtle, was wrong twice, and is not worth owning in two places.
 */
import {
  closePlanHarnessSession,
  createPlanHarnessSession,
  onHarnessEvent,
  sendPlanHarnessText,
} from "../shared/ipc.js";
import type {
  AcknowledgedResult,
  HarnessEventEnvelope,
  SessionReadyResult,
} from "../../../../packages/core/src/harness-host/protocol.js";

/**
 * The three session operations a turn needs, already bound to their owner.
 *
 * A scope carries the ownership key native checks each call against, so no
 * caller of `startAgentTurn` can send into a session it does not own.
 */
export interface TurnScope {
  create: (harnessId: string, modelId: string | null) => Promise<SessionReadyResult>;
  send: (sessionId: string, text: string) => Promise<AcknowledgedResult>;
  close: (sessionId: string) => Promise<AcknowledgedResult>;
}

/** A turn owned by one plan, in that plan's execution scope. */
export function planTurnScope(planId: string, repositoryId: string): TurnScope {
  return {
    create: (harnessId, modelId) => createPlanHarnessSession(planId, repositoryId, harnessId, modelId),
    send: (sessionId, text) => sendPlanHarnessText(planId, sessionId, text),
    close: (sessionId) => closePlanHarnessSession(planId, sessionId),
  };
}

/**
 * How long a turn may go without saying anything before it is treated as lost.
 *
 * Measured from the last event the agent produced, not from the start. A turn
 * that reads files, searches, and runs commands for twenty minutes is working,
 * not hung, and a deadline measured from the start would kill it and throw the
 * work away at the exact moment it was about to write. Silence is the signal
 * that something is actually wrong.
 */
export const AGENT_TURN_IDLE_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * The ceiling no amount of progress extends past.
 *
 * An agent looping forever would emit events forever, so the idle rule alone is
 * not a bound. This exists to keep one, and is deliberately far above any turn
 * a person would still be waiting for.
 */
export const AGENT_TURN_CEILING_MS = 60 * 60 * 1000;

/** How often the deadline is re-checked. Coarse: it decides nothing urgent. */
const DEADLINE_TICK_MS = 5_000;

/** Shown when the session could not be closed, so the agent may still write. */
export const UNCONTROLLED_COPY = "Exec couldn't stop the agent. Try again.";

/**
 * How a turn ended, and - just as important - whether the session behind it is
 * proven closed.
 *
 * `completed`, `stopped`, and `failed` all mean the same thing about the agent:
 * it cannot write again. `stopped` is a first-class outcome, not an error, because
 * the person asked for it. `uncontrolled` is the one termination where closure
 * was not achieved, so no returned output may be classified or applied behind
 * it.
 *
 * Settlement is a value rather than a rejection precisely so this distinction
 * cannot be lost: a thrown close failure is indistinguishable from any other
 * error at a `catch`, and was therefore swallowed as a normal completion.
 */
export type TurnTermination =
  | { kind: "completed" }
  | { kind: "stopped" }
  | { kind: "failed"; message: string }
  | { kind: "uncontrolled"; message: string };

/** How the turn itself ended, before the session's closure is known. */
type TurnEnd = Exclude<TurnTermination, { kind: "uncontrolled" }>;

/**
 * What the agent is doing right now, in the harness's own words.
 *
 * Exec does not translate one harness's vocabulary into another's, so this is
 * passed through as reported. It exists so a surface can show that a long turn
 * is working rather than hung - the single most common reason a person kills a
 * turn that was about to succeed.
 */
export interface TurnProgress {
  label: string;
  detail?: string;
}

/** The label to show for one event, or null when it says nothing useful. */
function progressOf(event: HarnessEventEnvelope["event"]): TurnProgress | null {
  if (event.kind === "activity") {
    return { label: event.label, detail: event.detail };
  }
  // An item is only worth announcing while it is being worked on. A finished
  // one would leave the surface describing the past as though it were now.
  if (event.kind === "item_upsert" && event.normalizedStatus === "working" && event.title) {
    return { label: event.title };
  }
  return null;
}

export interface AgentTurnHandle {
  /**
   * Settles when the turn ends. Never rejects: every way a turn can end,
   * including a session that would not close, is one of the terminations.
   */
  readonly settled: Promise<TurnTermination>;
  /**
   * End the turn early. The agent cannot write once this resolves, and
   * `settled` resolves with `stopped` so no caller is left awaiting forever.
   * Rejects when the session could not be closed, because a close that failed
   * is not a stop.
   */
  stop: () => Promise<void>;
  /**
   * Whether the session is proven closed. Ownership of a handle may only be
   * released once this is true; anything else is a live agent with no owner.
   */
  isClosed: () => boolean;
  /** The authoritative assistant message produced by this turn. */
  outputText: () => string;
  /**
   * Last resort when the surface is going away: stop observing the session
   * even though it may not have closed. Only for unmount, and only after
   * `stop` has been tried, because it trades observability for not leaking a
   * listener into a surface that no longer exists.
   */
  release: () => void;
}

/**
 * Start a turn and hand back a handle. The session is always closed exactly
 * once, whether the turn settles, times out, or is stopped.
 */
export async function startAgentTurn(
  scope: TurnScope,
  harnessId: string,
  modelId: string,
  prompt: string,
  onProgress?: (progress: TurnProgress) => void,
): Promise<AgentTurnHandle> {
  const session = await scope.create(harnessId, modelId === "default" ? null : modelId);
  const sessionId = session.binding.sessionId;

  // First writer wins, so a late event cannot re-decide how the turn ended.
  let settleEnd: (end: TurnEnd) => void = () => undefined;
  const ended = new Promise<TurnEnd>((resolve) => {
    settleEnd = resolve;
  });
  const failed = (message: string): TurnEnd => ({ kind: "failed", message });

  // From here on the session exists, so every failure path must close it. A
  // session created and then abandoned keeps an agent alive with nobody
  // watching it and nobody able to stop it.
  const abandonSession = async (error: unknown): Promise<never> => {
    await scope.close(sessionId).catch(() => undefined);
    throw error instanceof Error ? error : new Error("The agent couldn't start. Try again.");
  };

  // Every event from this session is proof of life, whatever it says.
  let lastEventAt = Date.now();
  const completedMessages = new Map<string, string>();
  const messageDeltas = new Map<string, string>();

  const unlisten = await onHarnessEvent((envelope) => {
    if (envelope.sessionId !== sessionId) return;
    lastEventAt = Date.now();
    if (envelope.event.kind === "message_delta") {
      messageDeltas.set(
        envelope.event.itemId,
        `${messageDeltas.get(envelope.event.itemId) ?? ""}${envelope.event.text}`,
      );
    }
    if (envelope.event.kind === "message_completed") {
      completedMessages.set(envelope.event.itemId, envelope.event.text);
    }
    if (onProgress) {
      const progress = progressOf(envelope.event);
      if (progress) onProgress(progress);
    }
    if (envelope.event.kind === "approval_request" || envelope.event.kind === "question") {
      settleEnd(failed("The agent needs attention in its conversation."));
      return;
    }
    if (envelope.event.kind === "error") {
      settleEnd(failed("The agent couldn't finish. Try again."));
      return;
    }
    if (envelope.event.kind === "turn" && envelope.event.status !== "started") {
      if (envelope.event.status === "completed") settleEnd({ kind: "completed" });
      else settleEnd(failed("The agent couldn't finish. Try again."));
    }
  }).catch(abandonSession);

  // Stopping twice is not an error, but unsubscribing twice is a second call
  // into a subscription that no longer exists, so it is made idempotent here
  // rather than at each of the three places that can be last.
  let listening = true;
  const stopListening = (): void => {
    if (!listening) return;
    listening = false;
    unlisten();
  };

  /**
   * Close the session, and only then stop watching it.
   *
   * Two properties matter and both were once wrong. The close is *retryable*:
   * a rejected attempt is not remembered as the outcome, because a session we
   * failed to close is still open and a later attempt must be allowed to
   * succeed. And the listener outlives a failed close, because a turn we could
   * not stop is exactly the turn that most needs to stay observable.
   *
   * Success is memoised, so `stop` and the settle path never double-close.
   */
  let closed: Promise<void> | null = null;
  let isClosed = false;
  const close = (): Promise<void> => {
    if (closed) return closed;
    const attempt = (async () => {
      await scope.close(sessionId);
      isClosed = true;
      stopListening();
    })();
    closed = attempt;
    // Forget a failure so the next caller retries rather than inheriting it.
    attempt.catch(() => {
      if (closed === attempt) closed = null;
    });
    return attempt;
  };

  const settled = (async (): Promise<TurnTermination> => {
    let timeoutId = 0;
    let end: TurnEnd;
    try {
      // A send failure needs no rollback of its own: the close below runs on
      // every exit from this turn.
      await scope.send(sessionId, prompt);
      const startedAt = Date.now();
      // Sending is itself proof of life, and resets the clock: the create above
      // can be slow, and a turn must not inherit a deadline it never used.
      lastEventAt = startedAt;
      end = await Promise.race([
        ended,
        new Promise<TurnEnd>((resolve) => {
          timeoutId = window.setInterval(() => {
            const now = Date.now();
            if (now - lastEventAt < AGENT_TURN_IDLE_TIMEOUT_MS
              && now - startedAt < AGENT_TURN_CEILING_MS) return;
            resolve(failed("The agent stopped responding."));
          }, DEADLINE_TICK_MS);
        }),
      ]);
    } catch (error) {
      end = failed(
        error instanceof Error && error.message
          ? error.message
          : "The agent couldn't finish. Try again.",
      );
    } finally {
      window.clearInterval(timeoutId);
    }
    // How the turn ended is only half of the answer. Until the session is
    // proven closed the agent may still write, so a failed close outranks every
    // other ending: reporting `completed` here is what let a caller classify
    // and restore a document behind a live agent.
    try {
      await close();
    } catch {
      return { kind: "uncontrolled", message: UNCONTROLLED_COPY };
    }
    return end;
  })();

  return {
    settled,
    isClosed: () => isClosed,
    outputText: () => [...completedMessages.values()].at(-1)
      ?? [...messageDeltas.values()].at(-1)
      ?? "",
    stop: async () => {
      // Close first, and let a failure propagate: the agent must be *proven*
      // unable to write before a caller restores the document behind it.
      try {
        await close();
      } catch {
        throw new Error(UNCONTROLLED_COPY);
      }
      // Then release anyone awaiting the turn. Without this the caller waits on
      // a promise nothing will ever settle, and the surface stays "thinking…"
      // with no way back.
      settleEnd({ kind: "stopped" });
    },
    release: () => {
      stopListening();
      // Honest about what this is: the session was never proven closed, so the
      // turn ends unresolved rather than as a clean stop.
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
  if (termination.kind === "failed" || termination.kind === "uncontrolled") {
    throw new Error(termination.message);
  }
  return handle.outputText();
}
