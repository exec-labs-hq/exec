/**
 * What the agent is told about a request that was spoken, ahead of the person's own words.
 *
 * Why: the agent cannot know the request came by voice, or that its answer will be read aloud,
 * unless it is told. It decides for itself whether the request is a lesson, so no keyword in the
 * person's words picks the path. A lesson is written in the interactive view format described in
 * the agent's Exec view guidance, which is why the brief only points to it. The chat shows only
 * what the person said; this goes to the agent alone.
 */
export const VOICE_BRIEF =
  '[Voice request. If the person asks you to explain or teach something, teach it with a lesson, as your Exec view guidance describes, '
  + 'instead of a long written reply. Never edit files to teach. '
  + 'For any other question, answer exactly what was asked. If the answer may have changed, such as the latest version or model of '
  + 'something, check a current primary source with your tools and say its date, or say you could not check instead of answering from memory. '
  + 'A question never authorizes editing files. Keep any written reply brief, in plain sentences that sound right read aloud.]';

/** The request as the agent receives it. */
export const withBrief = (text: string): string => `${VOICE_BRIEF}\n\n${text}`;
