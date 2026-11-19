/**
 * Follow one agent turn that the person asked for by voice, and report it so the voice can say it.
 *
 * Why: a spoken request is sent to the person's coding conversation like typed text, but nobody is
 * looking at the screen. Something has to watch the turn and say how it went: brief progress while it
 * works, one honest result at the end, and a plain failure if it cannot run. Nothing here decides
 * what the agent does or what it may touch; it only observes.
 * How it fits: `useVoiceTranscriptDelivery` calls this when a transcript carries a delegation id.
 */

import { hasLesson } from '../../intelligent-ui/public.js';
import { TurnDigest } from '../model/turn-digest.js';
import { isServiceError } from '../../../platform/tauri/client.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import type { DelegationUpdateKind } from '../../../platform/tauri/voice.js';
import {
  listenForAgentTurn,
  type TurnDecision,
  type TurnEnd,
  type TurnProgress,
} from '../../conversations/agent-turn-public.js';

export type Report = (kind: DelegationUpdateKind, text: string) => void;

/** Progress is background for the voice, not narration: a few updates, spaced out. */
export const MAX_PROGRESS_REPORTS = 6;
export const PROGRESS_GAP_MS = 2_500;
/** Far below the voice host's own silence limit (25 minutes), so one lost report never costs a task. */
export const KEEPALIVE_MS = 5 * 60_000;
/** How often the digest is asked whether the agent has something worth saying. The voice itself spaces and drops notes. */
export const NARRATION_TICK_MS = 2_000;

export const NEEDS_APPROVAL = 'The agent is waiting for your approval in the conversation.';
export const NEEDS_ANSWER = 'The agent has a question for you in the conversation.';
/**
 * How long the agent may be silent before the wait is given up. It is silence, not total time: a
 * coding agent may work for an hour, and every step it reports restarts the clock. While it waits for
 * the person the clock is stopped. The voice host's own idle limit is longer, so this one reports first.
 */
export const TURN_DEADLINE_MS = 20 * 60_000;
export const TOO_LONG = 'That took too long, so I stopped waiting.';
/**
 * A working conversation takes one request at a time, and the engine refuses a second before saving it.
 * That is not a failure: nothing was sent, and the person is told what to do.
 */
export const BUSY_SENTENCE =
  "The agent is still working on your last request, so I haven't sent that yet. Ask me how it's going, or say it again when it's done.";
const BUSY_CODE = 'conversation_busy';
const COULDNT_START = "I couldn't send that to the agent.";
export const STOPPED = 'The agent was stopped before it finished.';
const NO_REPLY = 'The agent finished without a written reply.';

export interface DelegatedTurn {
  sessionId: string;
  /** Sends the request into the conversation. Rejects if it cannot. */
  submit: () => Promise<void>;
  report: Report;
  /** The agent has begun writing a lesson. Called once, so the Console can be brought to it. */
  onLesson?: () => void;
  /** Called once with the authoring turn id once `submit` has started the turn. */
  onTurn?: (turnId: string) => void;
  /** True when this turn was interrupted by voice `stop_task`, so it settles silently. */
  stoppedByVoice?: () => boolean;
  now?: () => number;
  deadlineMs?: number;
}

export async function runDelegatedTurn({
  sessionId,
  submit,
  report,
  onLesson,
  onTurn,
  stoppedByVoice,
  now = Date.now,
  deadlineMs = TURN_DEADLINE_MS,
}: DelegatedTurn): Promise<void> {
  let settle: (end: TurnEnd) => void = () => undefined;
  const ended = new Promise<TurnEnd>((resolve) => { settle = resolve; });
  let stream: { outputText: () => string; markSubmitted: () => void; stopListening: () => void } | null = null;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let armed = false;
  // Restarted by every step the agent reports; stopped while it waits for the person.
  const arm = (): void => {
    clearTimeout(deadline);
    if (armed) deadline = setTimeout(() => settle({ kind: 'failed', message: TOO_LONG }), deadlineMs);
  };
  const digest = new TurnDigest(now());
  let reported = 0;
  let lastAt = -Infinity;
  let lastLabel = '';
  const onProgress = (progress: TurnProgress): void => {
    arm();
    if (progress.status === 'working') digest.activity(progress.label, progress.detail);
    const at = now();
    // The cap keeps the voice from narrating, but the voice host also times a task by the reports it gets.
    // Once the cap is used, one report every KEEPALIVE_MS proves the task is alive without narrating.
    const keepAlive = reported >= MAX_PROGRESS_REPORTS && at - lastAt >= KEEPALIVE_MS;
    if (!keepAlive && (reported >= MAX_PROGRESS_REPORTS || progress.label === lastLabel || at - lastAt < PROGRESS_GAP_MS)) return;
    if (!keepAlive) reported += 1;
    lastAt = at;
    lastLabel = progress.label;
    report('progress', progress.detail ? `${progress.label}: ${progress.detail}` : progress.label);
  };
  let asked = false;
  const onDecision = (decision: TurnDecision): void => {
    if (asked) return;
    asked = true;
    clearTimeout(deadline);
    report('say', decision.kind === 'approval_request' ? NEEDS_APPROVAL : NEEDS_ANSWER);
  };

  let announced = false;
  const onText = (text: string): void => {
    digest.text(text);
    if (announced || !onLesson || !hasLesson(text)) return;
    announced = true;
    onLesson();
  };

  // Listen before sending, so the first events of the turn cannot be missed.
  stream = await listenForAgentTurn(
    sessionId,
    settle,
    (message) => ({ kind: 'failed', message }),
    onProgress,
    onDecision,
    () => true,
    onText,
    { gateBeforeSubmit: true, onTurn },
  ).catch(() => null);
  if (!stream) {
    report('failed', COULDNT_START);
    return;
  }
  let narrator: ReturnType<typeof setInterval> | undefined;
  try {
    await submit();
    stream.markSubmitted();
    armed = true;
    arm();
    // A lesson is spoken by its own lines, and a question for the person is theirs to answer: neither is narrated over.
    narrator = setInterval(() => {
      const note = asked || announced ? null : digest.note(now());
      if (note !== null) report('status', note);
    }, NARRATION_TICK_MS);
    const end = await ended;
    if (end.kind === 'completed') {
      const said = stream.outputText().trim() || NO_REPLY;
      report('done', said);
    } else if (end.kind === 'stopped' && stoppedByVoice?.()) {
      report('done', '');
    } else {
      const message = end.kind === 'stopped' ? STOPPED : end.message;
      report('failed', message);
    }
  } catch (reason) {
    if (isServiceError(reason) && reason.code === BUSY_CODE) report('done', BUSY_SENTENCE);
    else if (isServiceError(reason) && reason.code === 'send_delivery_unconfirmed') {
      report('done', "Your message is saved, but I couldn't confirm delivery. Check the bot before sending it again.");
    }
    else report('failed', errorMessage(reason, COULDNT_START));
  } finally {
    armed = false;
    clearInterval(narrator);
    clearTimeout(deadline);
    stream.stopListening();
  }
}
