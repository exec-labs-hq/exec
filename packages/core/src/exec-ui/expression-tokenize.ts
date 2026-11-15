import { UiExprError } from './values.js';

export type Token = { t: 'num' | 'str' | 'id' | 'p'; v: string };

const NUMBER_AT = /\d+(?:\.\d+)?/y;
const IDENT_AT = /[A-Za-z_$][\w$]*/y;
const PUNCT = ['===', '!==', '&&', '||', '==', '!=', '<=', '>=', '??', '**'];
const SINGLE = '+-*/%<>!?:,.()[]{}';
const ESCAPES: Record<string, string> = { n: '\n', t: '\t' };

function matchAt(pattern: RegExp, src: string, index: number): string | null {
  pattern.lastIndex = index;
  return pattern.exec(src)?.[0] ?? null;
}

export function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src.charAt(i);
    if (/\s/.test(c)) { i += 1; continue; }
    const number = matchAt(NUMBER_AT, src, i);
    if (number !== null) { tokens.push({ t: 'num', v: number }); i += number.length; continue; }
    const ident = matchAt(IDENT_AT, src, i);
    if (ident !== null) { tokens.push({ t: 'id', v: ident }); i += ident.length; continue; }
    if (c === '"' || c === "'") {
      let out = '';
      i += 1;
      while (i < src.length && src.charAt(i) !== c) {
        if (src.charAt(i) === '\\' && i + 1 < src.length) { i += 1; out += ESCAPES[src.charAt(i)] ?? src.charAt(i); } else out += src.charAt(i);
        i += 1;
      }
      if (i >= src.length) throw new UiExprError('Unterminated string');
      tokens.push({ t: 'str', v: out });
      i += 1;
      continue;
    }
    const multi = PUNCT.find((op) => src.startsWith(op, i));
    if (multi) { tokens.push({ t: 'p', v: multi }); i += multi.length; continue; }
    if (!SINGLE.includes(c)) throw new UiExprError(`Unexpected character ${c}`);
    tokens.push({ t: 'p', v: c });
    i += 1;
  }
  return tokens;
}
