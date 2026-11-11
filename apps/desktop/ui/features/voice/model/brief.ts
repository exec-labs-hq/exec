/**
 * What the agent is told about a request that was spoken, ahead of the person's own words.
 *
 * Why: the agent cannot know the request came by voice, that its answer will be read aloud, or that
 * it can teach on the person's screen, unless it is told. It decides for itself whether the request
 * is a lesson, so no keyword in the person's words picks the path. The chat shows only what the
 * person said; this goes to the agent alone.
 */
export const VOICE_BRIEF =
  '[Voice request. Teaching is available: if the person asks you to explain or show something, teach it with '
  + 'explain_step and finish with explain_end, instead of a long written reply. Never edit files to teach. '
  + 'If the request is about their screen, a window, an image, or the UI, or asks you to guide an action there, call '
  + 'screen_read before explaining, and reason only from the image and text it returns, using its normalized coordinates. '
  + 'Call screen_read again before each new step or follow-up, because the screen may have changed. '
  + 'Draw on the Board (anchor {"type":"board"}) whenever the person asks for the board, a drawing or a diagram, even if you read the screen first; '
  + 'anchor to the screen_read frameId only when they ask for marks directly on their screen. '
  + 'Never invent what you did not see; if screen_read fails, say so plainly. '
  + 'For any other question, answer exactly what was asked. If the answer may have changed, such as the latest version or model of '
  + 'something, check a current primary source with your tools and say its date, or say you could not check instead of answering from memory. '
  + 'A question never authorizes editing files. Keep the reply brief, in plain sentences that sound right read aloud.]';

/** The request as the agent receives it. */
export const withBrief = (text: string): string => `${VOICE_BRIEF}\n\n${text}`;
