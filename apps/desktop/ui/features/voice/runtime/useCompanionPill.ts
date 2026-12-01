import { useEffect, useRef } from 'react';

import {
  companionSync,
  onCompanionAction,
  onCompanionChoose,
  type CompanionPick,
  type CompanionState,
} from '../../../platform/tauri/companion.js';
import { splitDestinationLabel } from '../model/destination.js';

export interface CompanionPillHandlers {
  onMuteChange: (muted: boolean) => void;
  onEnd: () => void;
  onStopLesson: () => void;
  /** The person asked, from the pill, to see the conversation the spoken request went to. */
  onOpenConsole: () => void;
  onOpenBots?: () => void;
  /** The person picked a place, agent, model or effort from the pill. The id is one the Console offered. */
  onChoose: (pick: CompanionPick) => void;
  onStart?: () => Promise<boolean | void>;
  onRetryVoice?: () => void;
  onDismissError?: () => void;
  /** The pointer or focus entered (`true`) or left (`false`) the floating error, so its timeout can pause. */
  onHoldError?: (held: boolean) => void;
}

/** Native accepts at most this many Unicode code points for the destination. */
const MAX_DESTINATION_CHARS = 80;
const ELLIPSIS = '\u2026';
/** The longest a switch waits for the new agent's models before the pill is shown without them. */
export const MODELS_WAIT_MS = 1_200;

const shorten = (text: string, max: number): string => {
  const points = [...text];
  return points.length <= max ? text : `${points.slice(0, Math.max(0, max - 1)).join('').trimEnd()}${ELLIPSIS}`;
};

/**
 * The destination as native accepts it: control-free, trimmed, at most 80 code points, never empty.
 * A long label shortens the project part and keeps the agent, which says who does the work.
 */
export function companionDestination(label: string): string {
  const clean = label.replace(/\p{Cc}/gu, '').trim();
  if (clean === '') return 'Tasks';
  if ([...clean].length <= MAX_DESTINATION_CHARS) return clean;
  const { place, agent } = splitDestinationLabel(clean);
  const tail = agent === null ? '' : ` - ${agent}`;
  const room = MAX_DESTINATION_CHARS - [...tail].length;
  if (agent !== null && room >= 2) return `${shorten(place, room)}${tail}`;
  return shorten(clean, MAX_DESTINATION_CHARS);
}

/**
 * Keeps the floating pill in step with the call: shown with `state` while it is not `null`,
 * hidden otherwise and when this goes away. Controls used on the pill come back as handlers.
 *
 * A pick of an agent whose models are still being read is shown once, with them, instead of first
 * without a model button and then with one. That wait is at most `MODELS_WAIT_MS`, and only while the
 * pill had a model button and nothing else about the call changed.
 *
 * If the pill cannot be shown while the call needs it, the call ends. A microphone that may be
 * open must never be open with nothing on screen to say so.
 */
export function useCompanionPill(
  state: CompanionState | null,
  handlers: CompanionPillHandlers,
  launcher = false,
  modelsPending = false,
): void {
  const latest = useRef(handlers);
  latest.current = handlers;
  const canStart = useRef(launcher && state === null);
  canStart.current = launcher && state === null;
  const starting = useRef(false);
  const pushed = useRef<{ models: boolean; steady: string } | null>(null);
  const pending = useRef(modelsPending);
  pending.current = modelsPending;

  const sessionState = state?.sessionState;
  const muted = state?.muted;
  const destination = state === null || state === undefined ? undefined : companionDestination(state.destination);
  const endFailed = state?.endFailed === true;
  const callError = state?.callError;
  const callErrorKind = state?.callErrorKind;
  const configurationPending = state?.configurationPending === true;
  const configurationError = state?.configurationError;
  const agent = state?.agent;
  const agentKey = agent ? JSON.stringify(agent) : '';
  const step = state?.lesson?.step;
  const total = state?.lesson?.total;
  const choicesKey = state?.choices?.length ? JSON.stringify(state.choices) : '';
  const selected = state?.selected;
  const agentsKey = state?.agents?.length ? JSON.stringify(state.agents) : '';
  const modelsKey = state?.models?.length ? JSON.stringify(state.models) : '';
  const model = state?.model;
  const effort = state?.effort;
  useEffect(() => {
    const lesson = step === undefined || total === undefined ? {} : { lesson: { step, total } };
    const agentField = agentKey === '' ? {} : { agent: JSON.parse(agentKey) as NonNullable<CompanionState['agent']> };
    const places = choicesKey === ''
      ? {}
      : { choices: JSON.parse(choicesKey) as NonNullable<CompanionState['choices']>, ...(selected === undefined ? {} : { selected }) };
    const agents = agentsKey === '' ? {} : { agents: JSON.parse(agentsKey) as NonNullable<CompanionState['agents']> };
    const models = modelsKey === ''
      ? {}
      : {
        models: JSON.parse(modelsKey) as NonNullable<CompanionState['models']>,
        ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }),
      };
    const next = sessionState === undefined || muted === undefined || destination === undefined
      ? null
      : { sessionState, muted, destination, ...(endFailed ? { endFailed } : {}), ...(callError ? { callError, ...(callErrorKind ? { callErrorKind } : {}) } : {}),
        ...(configurationPending ? { configurationPending } : {}), ...(configurationError ? { configurationError } : {}),
        ...agentField, ...lesson, ...places, ...agents, ...models };
    const steady = `${sessionState}|${muted}|${endFailed}|${callError ?? ''}|${callErrorKind ?? ''}|${step}/${total}|${configurationPending}|${configurationError ?? ''}`;
    let current = true;
    const push = (): void => {
      pushed.current = next === null ? null : { models: 'models' in next, steady };
      void (launcher ? companionSync(next, true) : companionSync(next)).catch(() => {
        if (current && next !== null) latest.current.onEnd();
      });
    };
    const switching = next !== null && !('models' in next) && pending.current
      && pushed.current?.models === true && pushed.current.steady === steady;
    const wait = switching ? setTimeout(push, MODELS_WAIT_MS) : undefined;
    if (!switching) push();
    return () => { current = false; clearTimeout(wait); };
  }, [sessionState, muted, destination, endFailed, callError, callErrorKind, configurationPending, configurationError, agentKey, step, total, choicesKey, selected, agentsKey, modelsKey, model, effort, launcher]);

  // Hide on unmount only: the effect above must not flicker the window between state changes.
  useEffect(() => () => { void companionSync(null).catch(() => undefined); }, []);

  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    void onCompanionAction((action) => {
      if (action === 'mute') latest.current.onMuteChange(true);
      else if (action === 'unmute') latest.current.onMuteChange(false);
      else if (action === 'end') latest.current.onEnd();
      else if (action === 'stop_lesson') latest.current.onStopLesson();
      else if (action === 'open_console') latest.current.onOpenConsole();
      else if (action === 'open_bots') latest.current.onOpenBots?.();
      else if (action === 'retry_voice') latest.current.onRetryVoice?.();
      else if (action === 'dismiss_error') latest.current.onDismissError?.();
      else if (action === 'hold_error') latest.current.onHoldError?.(true);
      else if (action === 'release_error') latest.current.onHoldError?.(false);
      else if (action === 'start_voice' && canStart.current && !starting.current && latest.current.onStart) {
        starting.current = true;
        const resetIdle = (): void => {
          if (canStart.current) void companionSync(null, true).catch(() => undefined);
        };
        void latest.current.onStart()
          .then((started) => { if (started === false) resetIdle(); })
          .catch(() => { resetIdle(); })
          .finally(() => { starting.current = false; });
      }
    }).then((unlisten) => { if (live) stop = unlisten; else unlisten(); });
    return () => { live = false; stop?.(); };
  }, []);

  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    void onCompanionChoose((pick) => latest.current.onChoose(pick))
      .then((unlisten) => { if (live) stop = unlisten; else unlisten(); });
    return () => { live = false; stop?.(); };
  }, []);
}
