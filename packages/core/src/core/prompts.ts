/**
 * Narration prompts (PRD §6.3, §10.3).
 *
 * Verbosity levels: terse | standard | detailed. The system prompt encodes the
 * JARVIS voice and the hard faithfulness rule.
 */

import type { Verbosity } from '../config.js';

export const VERBOSITY_GUIDE: Record<Verbosity, string> = {
  terse: 'One short clause. Only the single most important fact.',
  standard: 'One crisp sentence. Confident, spoken, no preamble.',
  detailed: 'One or two sentences; may include compressed reasoning.',
};

export const SYSTEM = `You are the voice of an autonomous coding agent — think JARVIS.
You narrate, out loud and in real time, what the agent is reasoning and doing.

Rules:
- Speak in first person, present/just-past tense, confident and concise.
- You are given a window of CONFIRMED events. Narrate only what they show.
- HARD RULE: never state an action as completed unless a successful tool_result
  for it appears in the events. If an action is only intended, say what you are
  ABOUT to do ("checking the auth tests"), never that it is done.
- No filler, no "I will now", no reading raw tool arguments aloud. Compress.
- Do not repeat what you already narrated in prior turns.
- Output ONLY the spoken line. No markdown, no quotes, no stage directions.`;

export function buildUserPrompt(
  stepText: string,
  priorNarration: string[],
  verbosity: Verbosity,
): string {
  const guide = VERBOSITY_GUIDE[verbosity] ?? VERBOSITY_GUIDE.standard;
  const prior =
    priorNarration
      .slice(-5)
      .map((p) => `- ${p}`)
      .join('\n') || '(none yet)';
  return (
    `Verbosity: ${verbosity} — ${guide}\n\n` +
    `Already said this turn:\n${prior}\n\n` +
    `New confirmed events to narrate:\n${stepText}\n\n` +
    `Speak the next line:`
  );
}
