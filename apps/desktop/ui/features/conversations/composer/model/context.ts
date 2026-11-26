import { PASTED_TEXT_ATTACHMENT_NAME, type PromptPastedTextAttachment } from '../attachments/public.js';

/**
 * Context a person attaches to a prompt, shown as chips above the composer.
 *
 * Pasting attached material into the draft made it and the instruction the
 * same editable blob: the words were in the way of typing, easy to mangle,
 * and impossible to tell apart from what the person meant to say. An attachment
 * is a different thing from a sentence, so it looks different - a chip you can
 * see, hover, and remove - and it is assembled into the message only at send.
 *
 * The chip is a label. The `text` is what the agent receives, and it is written
 * to carry every fact needed to act.
 */

/**
 * A one-shot "send this now" request from a surface outside the composer.
 *
 * The id is what makes it one-shot: the composer sends a given id exactly once,
 * so a re-render can never repeat a turn. The text is the ask that travels with
 * whatever is attached, and it is carried on the request rather than read from
 * the draft, because the draft state of the commit that raised the request has
 * not been applied yet.
 */
export interface ComposerSubmitRequest {
  id: number;
  text: string;
  /**
   * Send only when no draft is waiting. A send clears the draft, so a request the person did not type
   * (a button in the transcript) must not cost them a half-written message; the draft stays and is focused.
   */
  keepDraft?: boolean;
}

/**
 * A one-shot "this send failed" notice from a surface outside the composer.
 *
 * Speech reaches the harness by its own route, so a spoken task can fail while
 * the composer, which owns the only send-failure surface, knows nothing about
 * it. Shaped like {@link ComposerSubmitRequest} and answered the same way: the
 * id makes it one-shot, so a re-render cannot resurrect an error the person has
 * already dismissed.
 */
export interface ComposerSendFailure {
  id: number;
  message: string;
  /**
   * The exact text that failed to send.
   *
   * Retry resends this rather than the draft, because the words that failed did
   * not come from the draft and a retry must never send something the person
   * did not say. Empty text means there is nothing to resend, and the error is
   * shown without a retry action rather than with one that would do nothing.
   */
  text: string;
}

/** Shown when a failure carries no message a person could act on. */
export const SEND_FAILURE_FALLBACK = 'Try sending it again.';

/** Icon family of a chip; a chip with a glyph is shown on its own, never folded into "N findings". */
export type ComposerContextGlyph =
  | 'document' | 'frame' | 'image' | 'shape' | 'group' | 'text' | 'mention' | 'more' | 'here';

export interface ComposerContextItem {
  /** Stable per source item, so attaching the same item twice is one chip. */
  id: string;
  /** On the chip. Short enough for a 40-character pill. */
  label: string;
  /** The full label on hover, for when the chip had to truncate. */
  detail: string;
  /** What is actually sent, ahead of the person's own words. Empty means the chip only labels structure. */
  text: string;
  /** System-provided context stays out of the person's visible message. */
  includeInTranscript?: false;
  glyph?: ComposerContextGlyph;
  /**
   * A long body sent as the existing pasted-text attachment instead of message text, so the transcript shows
   * the normal attachment card and not a wall of text. Such an item leaves `text` empty.
   */
  pastedText?: string;
}

/** The message a submit actually carries: attachments first, then the ask. */
export function withContext(items: readonly ComposerContextItem[], typed: string): string {
  const attached = items.map((item) => item.text).filter((text) => text !== '').join("\n\n---\n\n");
  if (attached === '') return typed;
  return typed ? `${attached}\n\n---\n\n${typed}` : attached;
}

/** The chips that carry a pasted body, as the attachments the send pipeline already knows. */
export function contextPastedText(items: readonly ComposerContextItem[]): PromptPastedTextAttachment[] {
  return items.flatMap((item) => item.pastedText
    ? [{ kind: 'pasted-text' as const, id: item.id, name: PASTED_TEXT_ATTACHMENT_NAME, text: item.pastedText }]
    : []);
}
