/**
 * Lezer Markdown extension for mathematical (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`),
 * standalone chemical (`\ce{...}`, `\pu{...}`), highlighted (`==...==`), keyboard (`++...++`),
 * and footnote reference (`[^id]`) expressions.
 *
 * Runs before `Escape` and `Emphasis` so LaTeX subscripts (`_`), superscripts (`^`),
 * matrix line breaks (`\\`), and braces (`\{`) are preserved intact inside formulas.
 */
import type { BlockContext, InlineContext, Line, MarkdownConfig } from '@lezer/markdown';

function isSpaceOrControl(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function parseDelimitedBlock(
  cx: BlockContext,
  line: Line,
  openToken: string,
  closeToken: string,
): boolean {
  const rest = line.text.slice(line.pos);
  if (!rest.startsWith(openToken)) return false;

  const from = cx.lineStart + line.pos;
  const openMark = cx.elt('MathMark', from, from + openToken.length);
  const afterOpen = rest.slice(openToken.length).trimEnd();
  if (afterOpen.length >= closeToken.length && afterOpen.endsWith(closeToken)) {
    const closeIdx = line.text.lastIndexOf(closeToken);
    const closeFrom = cx.lineStart + closeIdx;
    const to = closeFrom + closeToken.length;
    cx.nextLine();
    cx.addElement(cx.elt('BlockMath', from, to, [openMark, cx.elt('MathMark', closeFrom, to)]));
    return true;
  }

  while (cx.nextLine()) {
    const closeIdx = line.text.indexOf(closeToken, line.pos);
    if (closeIdx >= 0) {
      const closeFrom = cx.lineStart + closeIdx;
      const to = closeFrom + closeToken.length;
      cx.nextLine();
      cx.addElement(cx.elt('BlockMath', from, to, [openMark, cx.elt('MathMark', closeFrom, to)]));
      return true;
    }
  }
  return false;
}

function parseInlineDollarMath(cx: InlineContext, pos: number): number {
  if (pos > cx.offset && cx.char(pos - 1) === 92 /* \ */) return -1;

  if (cx.char(pos + 1) === 36 /* $ */) {
    for (let scan = pos + 2; scan <= cx.end - 2; scan += 1) {
      if (cx.char(scan) === 92 /* \ */) {
        scan += 1;
        continue;
      }
      if (cx.char(scan) === 36 && cx.char(scan + 1) === 36) {
        if (scan === pos + 2) return -1;
        return cx.addElement(
          cx.elt('InlineMath', pos, scan + 2, [
            cx.elt('MathMark', pos, pos + 2),
            cx.elt('MathMark', scan, scan + 2),
          ]),
        );
      }
    }
    return -1;
  }

  const afterOpen = cx.char(pos + 1);
  if (afterOpen < 0 || isSpaceOrControl(afterOpen)) return -1;

  for (let scan = pos + 1; scan < cx.end; scan += 1) {
    const code = cx.char(scan);
    if (code === 92 /* \ */) {
      scan += 1;
      continue;
    }
    if (code === 36 /* $ */) {
      if (cx.char(scan + 1) === 36) return -1;
      const beforeClose = cx.char(scan - 1);
      if (isSpaceOrControl(beforeClose)) return -1;
      const afterClose = cx.char(scan + 1);
      if (isDigit(afterClose)) return -1;
      return cx.addElement(
        cx.elt('InlineMath', pos, scan + 1, [
          cx.elt('MathMark', pos, pos + 1),
          cx.elt('MathMark', scan, scan + 1),
        ]),
      );
    }
  }
  return -1;
}

function parseInlineBackslashMath(cx: InlineContext, pos: number): number {
  const second = cx.char(pos + 1);
  if (second === 40 /* ( */ || second === 91 /* [ */) {
    const closeTarget = second === 40 ? 41 /* ) */ : 93 /* ] */;
    for (let scan = pos + 2; scan <= cx.end - 2; scan += 1) {
      if (cx.char(scan) === 92 /* \ */ && cx.char(scan + 1) === closeTarget) {
        if (scan === pos + 2) return -1;
        return cx.addElement(
          cx.elt('InlineMath', pos, scan + 2, [
            cx.elt('MathMark', pos, pos + 2),
            cx.elt('MathMark', scan, scan + 2),
          ]),
        );
      }
    }
    return -1;
  }

  const prefix = cx.slice(pos, pos + 4);
  if (prefix === '\\ce{' || prefix === '\\pu{') {
    let depth = 1;
    for (let scan = pos + 4; scan < cx.end; scan += 1) {
      const code = cx.char(scan);
      if (code === 92 /* \ */) {
        scan += 1;
        continue;
      }
      if (code === 123 /* { */) depth += 1;
      else if (code === 125 /* } */) {
        depth -= 1;
        if (depth === 0) {
          return cx.addElement(cx.elt('InlineMath', pos, scan + 1, []));
        }
      }
    }
  }
  return -1;
}

function parsePairedDoubleToken(
  cx: InlineContext,
  pos: number,
  charCode: number,
  nodeName: string,
  markName: string,
): number {
  if (cx.char(pos + 1) !== charCode || cx.char(pos + 2) === charCode) return -1;
  const afterOpen = cx.char(pos + 2);
  if (afterOpen < 0 || isSpaceOrControl(afterOpen)) return -1;
  for (let scan = pos + 2; scan <= cx.end - 2; scan += 1) {
    const code = cx.char(scan);
    if (code === 10 || code === 13) return -1;
    if (code === charCode && cx.char(scan + 1) === charCode) {
      if (scan === pos + 2 || isSpaceOrControl(cx.char(scan - 1))) return -1;
      return cx.addElement(
        cx.elt(nodeName, pos, scan + 2, [
          cx.elt(markName, pos, pos + 2),
          cx.elt(markName, scan, scan + 2),
        ]),
      );
    }
  }
  return -1;
}

function parseFootnoteRef(cx: InlineContext, pos: number): number {
  if (cx.char(pos + 1) !== 94 /* ^ */) return -1;
  for (let scan = pos + 2; scan < cx.end; scan += 1) {
    const code = cx.char(scan);
    if (code === 93 /* ] */) {
      if (scan === pos + 2 || cx.char(scan + 1) === 58 /* : */) return -1;
      return cx.addElement(
        cx.elt('FootnoteRef', pos, scan + 1, [
          cx.elt('FootnoteMark', pos, pos + 2),
          cx.elt('FootnoteMark', scan, scan + 1),
        ]),
      );
    }
    const valid =
      (code >= 48 && code <= 57)
      || (code >= 65 && code <= 90)
      || (code >= 97 && code <= 122)
      || code === 45
      || code === 95;
    if (!valid) return -1;
  }
  return -1;
}

export const mathMarkdownExtension: MarkdownConfig = {
  defineNodes: [
    { name: 'BlockMath', block: true },
    'InlineMath',
    'MathMark',
    'Highlight',
    'HighlightMark',
    'Kbd',
    'KbdMark',
    'FootnoteRef',
    'FootnoteMark',
  ],
  parseBlock: [
    {
      name: 'BlockMath',
      before: 'FencedCode',
      endLeaf(_cx, line) {
        const rest = line.text.slice(line.pos);
        return rest.startsWith('$$') || rest.startsWith('\\[');
      },
      parse(cx, line) {
        return parseDelimitedBlock(cx, line, '$$', '$$') || parseDelimitedBlock(cx, line, '\\[', '\\]');
      },
    },
  ],
  parseInline: [
    {
      name: 'InlineMath',
      before: 'Escape',
      parse(cx, next, pos) {
        if (next === 36 /* $ */) return parseInlineDollarMath(cx, pos);
        if (next === 92 /* \ */) return parseInlineBackslashMath(cx, pos);
        if (next === 61 /* = */) return parsePairedDoubleToken(cx, pos, 61, 'Highlight', 'HighlightMark');
        if (next === 43 /* + */) return parsePairedDoubleToken(cx, pos, 43, 'Kbd', 'KbdMark');
        if (next === 91 /* [ */) return parseFootnoteRef(cx, pos);
        return -1;
      },
    },
  ],
};
