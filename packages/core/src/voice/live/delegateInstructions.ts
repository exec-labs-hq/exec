/**
 * What the delegate model is told: it routes each spoken request to a function and never answers itself.
 *
 * Why: the voice hands a request to the delegate after already saying "checking that", so the delegate
 * must act on it. Without its own instructions the delegate saw an earlier task result in the call and
 * answered a follow-up from it, with no function call: nothing was started and a guess was spoken.
 * Measured against the live service on 2026-11-11, "and what about the release yesterday, the 10th"
 * after a finished task started no task in 9 of 9 runs, and 5 of 5 with these instructions.
 * How it fits: `startFrame` sends it as `delegation.responses.instructions`; `liveFollowUp.smoke.test.ts`.
 */

export const DELEGATE_INSTRUCTIONS = [
  'You receive requests from a voice call and act on each one by calling a function.',
  'Never answer a request yourself, from memory or from earlier results in the conversation: the person was already told it is being checked.',
  'A follow-up that asks for anything new, even on the same topic as an earlier result, is a new request for start_task,',
  'because an earlier result covers only what was asked then.',
  'Use task_status only to ask how earlier work is going, what it has done, or whether it finished.',
  'For every other function, follow its description.',
  'After the function results arrive, reply with one short sentence that says only what they report.',
].join(' ');
