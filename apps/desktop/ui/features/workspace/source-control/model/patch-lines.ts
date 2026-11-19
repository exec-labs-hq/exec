export interface ReviewPatchLine {
  key: number;
  text: string;
  oldLine: number | null;
  newLine: number | null;
  side: 'LEFT' | 'RIGHT' | null;
}

/** Only positions inside a real unified hunk can become review comment targets. */
export function reviewPatchLines(patch: string): ReviewPatchLine[] {
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  return patch.split('\n').map((text, key) => {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      inHunk = true;
      return { key, text, oldLine: null, newLine: null, side: null };
    }
    if (!inHunk || text.startsWith('\\') || !text.length)
      return { key, text, oldLine: null, newLine: null, side: null };
    if (text.startsWith('-')) return { key, text, oldLine: oldLine++, newLine: null, side: 'LEFT' };
    if (text.startsWith('+')) return { key, text, oldLine: null, newLine: newLine++, side: 'RIGHT' };
    if (text.startsWith(' ')) return { key, text, oldLine: oldLine++, newLine: newLine++, side: 'RIGHT' };
    inHunk = false;
    return { key, text, oldLine: null, newLine: null, side: null };
  });
}
