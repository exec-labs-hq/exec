import type { BinaryOp, Expr } from './types.js';
import { UiExprError } from './values.js';

export const MAX_EXPRESSION_LENGTH = 2_000;
const MAX_DEPTH = 32;

type Token = { t: 'num' | 'str' | 'id' | 'p'; v: string };

const PUNCT = ['===', '!==', '&&', '||', '==', '!=', '<=', '>=', '??', '**'];
const SINGLE = '+-*/%<>!?:,.()[]{}';
const ESCAPES: Record<string, string> = { n: '\n', t: '\t' };

function tokenize(src: string): Token[] {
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

/** Binding power per binary operator. `===` and `!==` are accepted as spellings of `==` and `!=`. */
const POWER: Record<string, number> = {
  '??': 1, '||': 2, '&&': 3, '==': 4, '!=': 4, '===': 4, '!==': 4,
  '<': 5, '<=': 5, '>': 5, '>=': 5, '+': 6, '-': 6, '*': 7, '/': 7, '%': 7, '**': 8,
};
const CANONICAL: Record<string, BinaryOp> = { '===': '==', '!==': '!=' };

class ExpressionParser {
  private pos = 0;
  private depth = 0;
  constructor(private readonly tokens: Token[]) {}

  parse(): Expr {
    const expr = this.ternary();
    if (this.pos < this.tokens.length) throw new UiExprError('Unexpected trailing input');
    return expr;
  }

  private peek(): Token | undefined { return this.tokens[this.pos]; }
  private isPunct(v: string): boolean { const t = this.peek(); return t?.t === 'p' && t.v === v; }
  private expect(v: string): void {
    if (!this.isPunct(v)) throw new UiExprError(`Expected ${v}`);
    this.pos += 1;
  }

  private nested<T>(parse: () => T): T {
    this.depth += 1;
    if (this.depth > MAX_DEPTH) throw new UiExprError('Expression is nested too deeply');
    try { return parse(); } finally { this.depth -= 1; }
  }

  private ternary(): Expr {
    return this.nested(() => {
      const test = this.binary(0);
      if (!this.isPunct('?')) return test;
      this.pos += 1;
      const yes = this.ternary();
      this.expect(':');
      return { k: 'cond', test, yes, no: this.ternary() };
    });
  }

  private binary(min: number): Expr {
    let left = this.unary();
    for (;;) {
      const token = this.peek();
      const power = token?.t === 'p' ? POWER[token.v] : undefined;
      if (!token || power === undefined || power <= min) return left;
      this.pos += 1;
      // `**` binds to the right: 2 ** 3 ** 2 is 2 ** 9.
      const right = this.binary(token.v === '**' ? power - 1 : power);
      left = { k: 'bin', op: CANONICAL[token.v] ?? (token.v as BinaryOp), l: left, r: right };
    }
  }

  private unary(): Expr {
    if (this.isPunct('!') || this.isPunct('-')) {
      const op = this.tokens[this.pos]!.v as '!' | '-';
      this.pos += 1;
      // Mathematical precedence: `-x ** 2` parses as `-(x ** 2)` while `2 ** -3` still parses `-3`.
      return this.nested(() => ({ k: 'un', op, arg: op === '-' ? this.binary(7) : this.unary() }));
    }
    return this.postfix(this.primary());
  }

  private postfix(base: Expr): Expr {
    let expr = base;
    for (;;) {
      if (this.isPunct('.')) {
        this.pos += 1;
        const name = this.peek();
        if (name?.t !== 'id') throw new UiExprError('Expected a property name');
        this.pos += 1;
        expr = { k: 'member', obj: expr, prop: name.v };
      } else if (this.isPunct('[')) {
        this.pos += 1;
        const index = this.ternary();
        this.expect(']');
        expr = { k: 'index', obj: expr, index };
      } else return expr;
    }
  }

  private list(close: string): Expr[] {
    const items: Expr[] = [];
    while (!this.isPunct(close)) {
      items.push(this.ternary());
      if (!this.isPunct(',')) break;
      this.pos += 1;
    }
    this.expect(close);
    return items;
  }

  private object(): Expr {
    const props: Array<[string, Expr]> = [];
    while (!this.isPunct('}')) {
      const key = this.peek();
      if (key?.t !== 'id' && key?.t !== 'str') throw new UiExprError('Expected a key');
      this.pos += 1;
      this.expect(':');
      props.push([key.v, this.ternary()]);
      if (!this.isPunct(',')) break;
      this.pos += 1;
    }
    this.expect('}');
    return { k: 'obj', props };
  }

  private primary(): Expr {
    const token = this.peek();
    if (!token) throw new UiExprError('Unexpected end of expression');
    this.pos += 1;
    if (token.t === 'num') return { k: 'lit', v: Number(token.v) };
    if (token.t === 'str') return { k: 'lit', v: token.v };
    if (token.t === 'id') {
      if (token.v === 'true') return { k: 'lit', v: true };
      if (token.v === 'false') return { k: 'lit', v: false };
      if (token.v === 'null') return { k: 'lit', v: null };
      if (!this.isPunct('(')) return { k: 'id', name: token.v };
      this.pos += 1;
      return { k: 'call', name: token.v, args: this.list(')') };
    }
    if (token.v === '(') {
      const inner = this.ternary();
      this.expect(')');
      return inner;
    }
    if (token.v === '[') return this.nested(() => ({ k: 'arr', items: this.list(']') }));
    if (token.v === '{') return this.nested(() => this.object());
    throw new UiExprError(`Unexpected ${token.v}`);
  }
}

/** Parses one expression. Throws {@link UiExprError} when it is not valid or is too large. */
export function parseExpression(source: string): Expr {
  if (source.length > MAX_EXPRESSION_LENGTH) throw new UiExprError('Expression is too long');
  return new ExpressionParser(tokenize(source)).parse();
}
