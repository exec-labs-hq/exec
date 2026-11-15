/**
 * Follows the voice's own transcript through a line and the line queued after it, and says when the
 * voice has moved on to the queued one.
 *
 * Why: a lesson's next line is asked for while the current one is still being said, so the voice
 * runs straight on with no quiet between them. Loudness can no longer tell where one line ends; the
 * words can. The voice sometimes says a word differently ("1" as "one") or adds or drops one, so a
 * heard word is matched only a few words ahead of where the voice is, and a run of misses widens
 * that window so it can catch up after a reworded phrase. The voice also runs two lines together in
 * its own words ("...by a hash function, and that function computes a number"), skipping the end of
 * one and the start of the next, so two words heard together that only the queued line has also mean
 * the voice is in it.
 *
 * Plain English: listen to the words, and notice when they start being the next sentence's words.
 */

const WINDOW = 4;
const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const COMMON_WORDS = new Set('a an the and or but to of in on at for from with by is are was were be it its this that as so if we you i our your'.split(' '));

/** Lowercase letters and digits only, with small numbers as words, so "1" and "One," are the same word. */
export function words(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word !== '')
    .map((word) => NUMBERS[Number(word)] ?? word);
}

export class LineAligner {
  private expected: string[] = [];
  private currentLength = 0;
  private position = 0;
  private misses = 0;
  private previous: string | null = null;
  private started = false;

  /** A distinctive word, adjacent pair, or the whole one-word line has been heard. */
  get begun(): boolean {
    return this.started;
  }

  /** Start following `current`, with `next` queued after it (or none yet). */
  follow(current: string, next: string | null): void {
    this.currentLength = words(current).length;
    this.expected = [...words(current), ...(next === null ? [] : words(next))];
    this.position = 0;
    this.misses = 0;
    this.previous = null;
    this.started = false;
  }

  /** Set or clear the queued line after `follow`. */
  queue(next: string | null): void {
    this.expected = [...this.expected.slice(0, this.currentLength), ...(next === null ? [] : words(next))];
  }

  /**
   * One transcript delta. Returns true the first time a heard word belongs to the queued line, and
   * from then on follows that line as the current one.
   */
  hear(text: string): boolean {
    let moved = false;
    for (const word of words(text)) {
      const previous = this.previous;
      const pair = previous === null ? -1 : this.queuedPair(previous, word);
      this.previous = word;
      const limit = Math.min(this.expected.length, this.position + WINDOW + this.misses);
      const near = this.expected.indexOf(word, this.position);
      const at = near !== -1 && near < limit ? near : pair;
      if (at === -1) {
        this.misses += 1;
        continue;
      }
      this.started ||= this.currentLength === 1 || !COMMON_WORDS.has(word)
        || (at > 0 && previous === this.expected[at - 1]);
      this.position = at + 1;
      this.misses = 0;
      if (at >= this.currentLength && this.currentLength < this.expected.length) {
        // Now inside the queued line: it is the current one, with nothing queued after it yet.
        this.expected = this.expected.slice(this.currentLength);
        this.position -= this.currentLength;
        this.currentLength = this.expected.length;
        moved = true;
      }
    }
    return moved;
  }

  /** Where `second` is in the queued line when "`first` `second`" is said there and nowhere in the current line, else -1. */
  private queuedPair(first: string, second: string): number {
    const at = (from: number, to: number): number => {
      for (let i = Math.max(from, 1); i < to; i += 1) if (this.expected[i - 1] === first && this.expected[i] === second) return i;
      return -1;
    };
    if (this.currentLength >= this.expected.length || at(0, this.currentLength) !== -1) return -1;
    return at(this.currentLength + 1, this.expected.length);
  }
}
