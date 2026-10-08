export interface TextSegment {
  text: string;
  isMatch: boolean;
}

/** Splits text into alternating plain and matched segments for every query token occurrence. */
export function splitByMatches(text: string, tokens: readonly string[]): TextSegment[] {
  const lower = text.toLowerCase();
  const marked = new Array<boolean>(text.length).fill(false);
  for (const token of tokens) {
    for (let index = lower.indexOf(token); index !== -1; index = lower.indexOf(token, index + token.length)) {
      marked.fill(true, index, index + token.length);
    }
  }
  const segments: TextSegment[] = [];
  let start = 0;
  for (let index = 1; index <= text.length; index += 1) {
    if (index === text.length || marked[index] !== marked[start]) {
      segments.push({ text: text.slice(start, index), isMatch: marked[start] ?? false });
      start = index;
    }
  }
  return segments;
}
