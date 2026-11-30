import type { VoiceDrawingPayload } from '../../../platform/tauri/event-contract.js';

/**
 * What the agent is told about a request that was spoken, ahead of the person's own words.
 *
 * Why: the agent cannot know the request came by voice, or that its answer will be read aloud,
 * unless it is told. A plain answer is the default, because a lesson is slow to hear and heavy to
 * produce; the agent writes one only when the person asks to be taught, and offers one otherwise.
 * No keyword in the person's words picks the path, and "explain" alone does not. A lesson is written
 * in the interactive view format described in the agent's Exec view guidance, which is why the brief
 * only points to it. The chat shows only what the person said; this goes to the agent alone.
 */
export const VOICE_BRIEF =
  '[Voice request. Answer exactly what was asked, in one to three plain sentences that sound right read aloud. '
  + 'Teach with a lesson, as your Exec view guidance describes, only when the person asks to be taught or walked through a topic with several steps. '
  + 'For any other question, including yes or no questions, facts, comparisons and follow-ups, answer in words, and when a lesson would help, offer one in your closing sentence. '
  + 'Never edit files to teach. '
  + 'If the answer may have changed, such as the latest version or model of '
  + 'something, check a current primary source with your tools and say its date, or say you could not check instead of answering from memory. '
  + 'A question never authorizes editing files.]';

/**
 * The same for an agent running in a terminal. It cannot draw a lesson and its reply is not read aloud, so
 * this names neither; it keeps what applies to any agent: answer what was asked, and a question edits nothing.
 */
export const TERMINAL_VOICE_BRIEF =
  '[Voice request. Answer exactly what was asked, in a few plain sentences. '
  + 'If the answer may have changed, such as the latest version or model of something, '
  + 'check a current primary source with your tools and say its date, or say you could not check instead of answering from memory. '
  + 'A question never authorizes editing files.]';

/**
 * Tells the agent where to look. The picture is a file the agent opens like any other; it is
 * never in the chat, which shows only what the person said.
 */
const cleanMeta = (value: string | null | undefined): string =>
  (value ?? '').replace(/\s+/g, ' ').replace(/[[\]"\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim();

export function drawingNote(drawing: VoiceDrawingPayload | null | undefined): string | undefined {
  if (!drawing?.path) return undefined;
  const app = cleanMeta(drawing.app);
  const window = cleanMeta(drawing.window);
  const display = cleanMeta(drawing.display);
  const where = [app, window ? `"${window}"` : '', display].filter(Boolean).join(', ');
  if (drawing.tool === 'area') {
    return `[While asking, the person selected an area of their screen. Open this cropped screenshot of the selected region to see what they pointed at: ${drawing.path}`
      + `${where ? ` (taken in ${where})` : ''}. The cropped region shows what they mean by "this".]`;
  }
  return `[While asking, the person drew on their screen. Open this screenshot, which has their drawing on it, to see what they pointed at: ${drawing.path}`
    + `${where ? ` (taken in ${where})` : ''}. The drawing marks what they mean by "this".]`;
}

const briefed = (brief: string, text: string, note?: string): string => `${brief}${note ? `\n\n${note}` : ''}\n\n${text}`;

/** The request as a managed agent receives it. `note` is extra context for the agent alone. */
export const withBrief = (text: string, note?: string): string => briefed(VOICE_BRIEF, text, note);

/** The request as a terminal agent receives it. */
export const withTerminalBrief = (text: string, note?: string): string => briefed(TERMINAL_VOICE_BRIEF, text, note);
