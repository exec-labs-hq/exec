/**
 * What the voice is told after the person adds an idea to work that is still running.
 *
 * Why: the voice speaks only what it is told, so each outcome says exactly what happened and what the
 * person can do next. "Delivered" never claims the work changed: the agent takes the idea at its next
 * step, and some agents cannot take one mid-task at all. A refusal costs the running work nothing.
 * Pure data in and out so every outcome is tested without a screen.
 */

import type { SteerResult } from '../../../platform/tauri/harness/sessions.js';

export const NOTHING_TO_STEER =
  'Nothing asked for on this call is still running, so there is nothing to add the idea to. Offer to start it as a new request.';
export const STILL_STARTING =
  'That request is still starting, so nothing was sent yet. Ask them to give it a moment and say the idea again once it starts.';
export const COULDNT_STEER = "I couldn't pass that on. The chat can take it.";
const UNSUPPORTED =
  'This agent cannot take new ideas while it works, so nothing was sent and the work carries on. Offer to stop it and start again with the idea, or to wait until it finishes.';
const FINISHED =
  'The work finished just now, so the idea was not sent. Its result is on the way. Offer to start the idea as a new request.';
const DELIVERED =
  'The idea was passed to the agent, which takes it at its next step. Say it was passed along, and do not say anything has changed yet.';

export function steerOutput(result: SteerResult, request: string): Record<string, unknown> {
  if (result.delivered) return { ok: true, passedTo: request, note: DELIVERED };
  return { ok: false, error: result.reason === 'unsupported' ? UNSUPPORTED : FINISHED };
}
