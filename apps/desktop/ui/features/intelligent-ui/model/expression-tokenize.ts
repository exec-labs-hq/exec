import { UiExprError } from './values.js';

export type Token = { t: 'num' | 'str' | 'id' | 'p'; v: string };

const PUNCT = ['===', '!==', '&&', '||', '==', '!=', '<=', '>=', '??', '**'];
const SINGLE = '+-*/%<>!?:,.()[]{}';
const ESCAPES: Record<string, string> = { n: '\n', t: '\t' };

export function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src.charAt(i);
    if (/\s/.test(c)) { i += 1; continue; }
    const number = /^\d+(?:\.\d+)?/.exec(src.slice(i));
    if (number) { tokens.push({ t: 'num', v: number[0] }); i += number[0].length; continue; }
    const ident = /^[A-Za-z_$][\w$]*/.exec(src.slice(i));
    if (ident) { tokens.push({ t: 'id', v: ident[0] }); i += ident[0].length; continue; }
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
