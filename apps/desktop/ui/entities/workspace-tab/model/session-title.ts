const SESSION_TITLE_MAX = 48;

/** Strips attachment boilerplate and bounds a session title to a single readable line. */
export function cleanSessionTitle(rawTitle: string): string {
  let candidate = rawTitle.trim();
  if (/^Attached \d+ files?:/iu.test(candidate) || /^Attached (?:1 pasted text file|pasted text files):/iu.test(candidate)) {
    const blankSplit = candidate.split(/\r?\n\r?\n/u);
    if (blankSplit.length > 1 && blankSplit.slice(1).join(' ').trim()) {
      candidate = blankSplit.slice(1).join(' ').trim();
    } else {
      const inlineMatch = candidate.match(/Pasted text\.txt:\s*([\s\S]+)$/iu);
      candidate = inlineMatch?.[1]?.trim() ?? '';
    }
  }
  const singleLine = candidate.replace(/\s+/gu, ' ').trim();
  if (!singleLine || /^pasted text(?:\.txt)?$/iu.test(singleLine)) {
    return 'New chat';
  }
  if (singleLine.length <= SESSION_TITLE_MAX) return singleLine;
  const clipped = singleLine.slice(0, SESSION_TITLE_MAX - 1);
  const lastSpace = clipped.lastIndexOf(' ');
  const head = lastSpace >= Math.floor(SESSION_TITLE_MAX * 0.6) ? clipped.slice(0, lastSpace) : clipped;
  return `${head.trimEnd()}…`;
}
