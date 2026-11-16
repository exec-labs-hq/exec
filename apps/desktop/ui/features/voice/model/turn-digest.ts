/**
 * What an agent turn is doing right now, as one short note the voice can say.
 *
 * Why: an agent works for tens of seconds before its answer exists, and the voice has nothing to say
 * in that time. But the agent already narrates itself: a sentence it writes before a tool ("I'll check
 * the failing auth tests") is exactly "what I am doing and why", and the tool it then runs is "what I can
 * see". This keeps the newest of each and hands them over as a note, at a steady pace, only when
 * something changed. A sentence counts only once a tool follows it, so the answer being written at the
 * end is never narrated early: that is what the result is for. Private reasoning is never read.
 * How it fits: `delegated-turn` feeds it the turn's events and asks it for a note on a timer; the voice
 * says the note in its own words, or drops it if it is busy (`TaskVoice`).
 *
 * Plain English: "the agent said it would check the tests, and is now reading a file".
 */

export const FIRST_NOTE_MS = 3_000;
export const NOTE_GAP_MS = 6_000;
/** A turn that runs for an hour is still not narrated like a sports match. */
export const MAX_NOTES = 20;
/** Only the end of a message can hold its newest sentence, so a long answer is never scanned whole. */
const TAIL_CHARS = 600;
const MAX_SENTENCE_CHARS = 200;
const MIN_SENTENCE_CHARS = 12;
const MAX_LABEL_CHARS = 80;

const URL = /https?:\/\/\S+/g;
/** Long unbroken strings are tokens, keys and hashes far more often than words. */
const TOKEN = /[A-Za-z0-9_\-+/=]{24,}/g;
/** A path has none of these; a command line or a link has at least one. */
const UNSAFE_DETAIL = /[\s"'?=:]/;
const FILE = /^[\w.@~-]{1,60}\.[A-Za-z0-9]{1,6}$/;

/** The newest finished sentence of `text`. A sentence is finished by a space after it, or by the end of the text if `final`. */
export function lastSentence(text: string, final: boolean): string | null {
  const parts = text.slice(-TAIL_CHARS).trimStart().split(/(?<=[.!?])\s+/);
  const unfinished = parts.pop() ?? '';
  const sentence = (final && /[.!?]$/.test(unfinished) ? unfinished : parts.pop() ?? '').trim();
  return sentence.length < MIN_SENTENCE_CHARS ? null : clean(sentence, MAX_SENTENCE_CHARS);
}

/** A step as the person would hear it: no links, no keys, no command lines, and a file by its name only. */
export function describeStep(label: string, detail?: string): string {
  const step = clean(label, MAX_LABEL_CHARS);
  const path = detail?.trim() ?? '';
  // Only a bare path: anything with spaces, quotes or a link in it is a command or a query, and stays unsaid.
  const file = UNSAFE_DETAIL.test(path) ? '' : path.split('/').pop() ?? '';
  return FILE.test(file) ? `${step} ${file}` : step;
}

function clean(text: string, max: number): string {
  const plain = text.replace(URL, 'a link').replace(TOKEN, '').replace(/\s+/g, ' ').trim();
  return plain.length <= max ? plain : `${plain.slice(0, max).trimEnd()}...`;
}

export class TurnDigest {
  /** The message being written, as it stands. Only its end is ever read, and only when a tool starts. */
  private snapshot = '';
  /** The newest sentence the agent wrote before a tool, and the one still waiting to be said. */
  private lastSaid: string | null = null;
  private unsaid: string | null = null;
  private latest: string | null = null;
  private changed = false;
  private notes = 0;

  constructor(private lastNoteAt: number) {}

  /** The message being written grew. Called for every token, so it only remembers the text and reads none of it. */
  text(snapshot: string): void {
    this.snapshot = snapshot;
  }

  /** A tool started, so the sentence written before it was the agent saying what it was about to do. */
  activity(label: string, detail?: string): void {
    const said = lastSentence(this.snapshot, true);
    this.snapshot = '';
    if (said !== null && said !== this.lastSaid) {
      this.lastSaid = said;
      this.unsaid = said;
      this.changed = true;
    }
    const step = describeStep(label, detail);
    if (step !== '' && step !== this.latest) {
      this.latest = step;
      this.changed = true;
    }
  }

  /** The note to say now, or `null`: nothing new, too soon, or enough was said already. */
  note(now: number): string | null {
    if (!this.changed || this.notes >= MAX_NOTES) return null;
    if (now - this.lastNoteAt < (this.notes === 0 ? FIRST_NOTE_MS : NOTE_GAP_MS)) return null;
    this.changed = false;
    this.notes += 1;
    this.lastNoteAt = now;
    const opening = this.unsaid;
    this.unsaid = null;
    return [
      opening === null ? '' : `The agent said: "${opening}".`,
      this.latest === null ? '' : `Latest step: ${this.latest}.`,
    ].filter(Boolean).join(' ');
  }
}
