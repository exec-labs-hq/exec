/**
 * DualChannelParser — splits streaming model output into speech vs. screen.
 *
 * The system prompt asks the brain to wrap what should be spoken in
 * `<spoken>…</spoken>` and screen-only detail in `<screen>…</screen>`;
 * without this split, TTS would read entire diffs and file listings aloud.
 * Works on raw provider deltas, which can cut a tag anywhere ("<spo" + "ken>").
 * Data flow: kernel assistant_text_delta → VoxSession → here → spoken text to
 * SentenceBuffer/TTS, screen text to the transcript.
 */

const TAGS = ['<spoken>', '</spoken>', '<screen>', '</screen>'] as const;

/** What one push/flush released to each channel (either may be empty). */
export interface ChannelDelta {
  /** Text destined for TTS (was inside `<spoken>` tags). */
  spoken: string;
  /** Text destined for the transcript only (the default channel). */
  screen: string;
}

/**
 * Streaming parser for the assistant's dual-channel response contract.
 * Tags can be split across arbitrary provider deltas: "<spo" + "ken>".
 */
export class DualChannelParser {
  private buf = '';
  private mode: 'screen' | 'spoken' = 'screen';

  push(delta: string): ChannelDelta {
    this.buf += delta;
    return this.drain(false);
  }

  flush(): ChannelDelta {
    return this.drain(true);
  }

  reset(): void {
    this.buf = '';
    this.mode = 'screen';
  }

  private drain(force: boolean): ChannelDelta {
    let spoken = '';
    let screen = '';

    for (;;) {
      const tagStart = this.buf.indexOf('<');
      if (tagStart < 0) {
        if (force || !isTagPrefix(this.buf)) {
          if (this.mode === 'spoken') spoken += this.buf;
          else screen += this.buf;
          this.buf = '';
        }
        break;
      }

      if (tagStart > 0) {
        const text = this.buf.slice(0, tagStart);
        if (this.mode === 'spoken') spoken += text;
        else screen += text;
        this.buf = this.buf.slice(tagStart);
        continue;
      }

      const tag = TAGS.find((candidate) => this.buf.startsWith(candidate));
      if (tag) {
        this.mode = tag === '<spoken>' ? 'spoken' : 'screen';
        this.buf = this.buf.slice(tag.length);
        continue;
      }

      if (!force && isTagPrefix(this.buf)) break;

      if (this.mode === 'spoken') spoken += this.buf[0];
      else screen += this.buf[0];
      this.buf = this.buf.slice(1);
    }

    return { spoken, screen };
  }
}

/** Remove the channel tags from a complete text (transcript rendering shows
 * the full answer; only the live speech path needs the split). */
export function stripDualChannelTags(text: string): string {
  return text.replace(/<\/?(?:spoken|screen)>/g, '').trim();
}

function isTagPrefix(text: string): boolean {
  if (!text) return false;
  return TAGS.some((tag) => tag.startsWith(text));
}
