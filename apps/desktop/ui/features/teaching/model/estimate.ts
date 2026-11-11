/**
 * How long a sentence takes to say, before it has been said. The voice reports when a line starts
 * and ends but not how long it will be, and marks need a length to spread themselves over. A
 * conversational voice speaks about fifteen characters a second; the bounds keep a very short or
 * very long line from squeezing or stretching its marks into something unreadable.
 */
const MS_PER_CHAR = 65;
const MIN_MS = 1200;
const MAX_MS = 20_000;

export function estimateSayMs(text: string): number {
  return Math.min(MAX_MS, Math.max(MIN_MS, Math.round(text.length * MS_PER_CHAR)));
}
