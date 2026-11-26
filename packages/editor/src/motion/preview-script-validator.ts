import { MotionImportError } from './import-hyperframes-helpers.js';

const REGEX_KW: Readonly<Record<string, true>> = {
  return: true, throw: true, case: true, typeof: true, void: true, in: true, of: true, else: true, new: true, delete: true,
};
const UNSUPPORTED_KW: Readonly<Record<string, true>> = {
  switch: true, case: true, default: true, do: true,
  class: true, import: true, export: true, debugger: true, with: true, async: true, await: true, yield: true,
};
const MULTI_OPS = ['...', '===', '!==', '==', '!=', '<=', '>=', '=>', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '**'] as const;
const ALLOWED_PUNCTS: Readonly<Record<string, true>> = {
  '(': true, ')': true, '[': true, ']': true, '{': true, '}': true, ';': true, ',': true, '.': true,
  ':': true, '?': true, '=': true, '+': true, '-': true, '*': true, '/': true, '%': true, '<': true, '>': true, '!': true,
};
const PREC: Readonly<Record<string, number>> = {
  '||': 1, '??': 1, '&&': 2, '==': 3, '!=': 3, '===': 3, '!==': 3,
  '<': 4, '<=': 4, '>': 4, '>=': 4, in: 4, instanceof: 4,
  '+': 5, '-': 5, '*': 6, '/': 6, '%': 6, '**': 7,
};

interface Tok {
  readonly k: 'n' | 's' | 'r' | 'i' | 'p' | 'tpl' | 'eof';
  readonly v?: string | number;
  readonly p?: string;
  readonly f?: string;
  readonly s?: string[];
  readonly e?: string[];
}

function unesc(src: string, i: number): [string, number] {
  const nx = src[i + 1] ?? '';
  if (nx === 'x' && /^[0-9a-fA-F]{2}/.test(src.slice(i + 2, i + 4))) {
    return [String.fromCharCode(Number.parseInt(src.slice(i + 2, i + 4), 16)), i + 4];
  }
  if (nx === 'u' && src[i + 2] === '{') {
    const cl = src.indexOf('}', i + 3);
    if (cl > i + 3) return [String.fromCodePoint(Number.parseInt(src.slice(i + 3, cl), 16)), cl + 1];
  }
  if (nx === 'u' && /^[0-9a-fA-F]{4}/.test(src.slice(i + 2, i + 6))) {
    return [String.fromCharCode(Number.parseInt(src.slice(i + 2, i + 6), 16)), i + 6];
  }
  const map: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t', '0': '\0', b: '\b', f: '\f', v: '\v' };
  return [Object.hasOwn(map, nx) ? map[nx]! : nx, i + 2];
}

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i]!;
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i += 1; continue; }
    if (ch === '/' && src[i + 1] === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1; i += 2; continue; }
    if (ch === '/' && src[i + 1] !== '/' && src[i + 1] !== '*' && src[i + 1] !== '=') {
      const prev = out[out.length - 1];
      if (!prev || (prev.k === 'p' && prev.v !== ')' && prev.v !== ']' && prev.v !== '++' && prev.v !== '--') || (prev.k === 'i' && Object.hasOwn(REGEX_KW, String(prev.v)))) {
        let pat = '', inCls = false, closed = false;
        i += 1;
        while (i < n) {
          const rc = src[i]!;
          if (rc === '\\' && i + 1 < n) { pat += rc + src[i + 1]!; i += 2; continue; }
          if (rc === '[') inCls = true;
          else if (rc === ']') inCls = false;
          else if (rc === '/' && !inCls) { i += 1; closed = true; break; }
          pat += rc; i += 1;
        }
        if (!closed) throw new Error('Unterminated regular expression');
        const fl = /^[dgimsuvy]*/.exec(src.slice(i))?.[0] ?? '';
        i += fl.length; out.push({ k: 'r', p: pat, f: fl }); continue;
      }
    }
    if (ch === "'" || ch === '"') {
      const q = ch; let s = ''; i += 1;
      while (i < n && src[i] !== q) {
        if (src[i] === '\\' && i + 1 < n) { const u = unesc(src, i); s += u[0]; i = u[1]; }
        else s += src[i++];
      }
      if (i >= n) throw new Error('Unterminated string literal');
      i += 1; out.push({ k: 's', v: s }); continue;
    }
    if (ch === '`') {
      const strs: string[] = [], exprs: string[] = []; let seg = ''; i += 1;
      while (i < n && src[i] !== '`') {
        if (src[i] === '\\' && i + 1 < n) { const tu = unesc(src, i); seg += tu[0]; i = tu[1]; continue; }
        if (src[i] === '$' && src[i + 1] === '{') {
          strs.push(seg); seg = ''; i += 2; let d = 1, ex = '', sq = '';
          while (i < n && d > 0) {
            const ec = src[i]!;
            if (sq) {
              if (ec === '\\' && i + 1 < n) { ex += ec + src[i + 1]!; i += 2; continue; }
              if (ec === sq) sq = '';
              ex += src[i++]; continue;
            }
            if (ec === "'" || ec === '"' || ec === '`') sq = ec;
            else if (ec === '{') d += 1;
            else if (ec === '}') { d -= 1; if (d === 0) { i += 1; break; } }
            ex += src[i++];
          }
          if (d !== 0) throw new Error('Unterminated template interpolation');
          exprs.push(ex); continue;
        }
        seg += src[i++];
      }
      if (i >= n) throw new Error('Unterminated template literal');
      strs.push(seg); i += 1; out.push({ k: 'tpl', s: strs, e: exprs }); continue;
    }
    const num = /^(?:0x[0-9a-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?|\.\d+)/i.exec(src.slice(i));
    if (num) { out.push({ k: 'n', v: Number(num[0]) }); i += num[0].length; continue; }
    const id = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i));
    if (id) {
      if (Object.hasOwn(UNSUPPORTED_KW, id[0])) throw new Error(`Unsupported keyword "${id[0]}"`);
      out.push({ k: 'i', v: id[0] }); i += id[0].length; continue;
    }
    const op = MULTI_OPS.find((m) => src.startsWith(m, i) && !(m === '?.' && /\d/.test(src[i + 2] ?? '')));
    if (op) { out.push({ k: 'p', v: op }); i += op.length; continue; }
    if (!Object.hasOwn(ALLOWED_PUNCTS, ch)) throw new Error(`Unsupported operator "${ch}"`);
    out.push({ k: 'p', v: ch }); i += 1;
  }
  out.push({ k: 'eof', v: '' });
  return out;
}

function parseProgramOrExpr(src: string, exprOnly: boolean): void {
  const toks = tokenize(src);
  let pos = 0;
  const pk = (off = 0): Tok => toks[pos + off] ?? { k: 'eof', v: '' };
  const eat = (v?: string): Tok => {
    if (!v || pk().v === v) return toks[pos++] ?? { k: 'eof', v: '' };
    throw new Error(`Expected "${v}", got "${String(pk().v ?? pk().k)}"`);
  };
  const match = (v: string): boolean => (pk().v === v ? (pos += 1, true) : false);
  const semi = (): void => { while (match(';')); };

  function parsePat(): void {
    if (match('[')) {
      while (!match(']') && pk().k !== 'eof') {
        if (match(',')) continue;
        if (match('...')) { parsePat(); match(','); } else { parsePat(); if (match('=')) parseAssign(); match(','); }
      }
      return;
    }
    if (match('{')) {
      while (!match('}') && pk().k !== 'eof') {
        if (match('...')) { eat(); match(','); } else { eat(); if (match(':')) parsePat(); if (match('=')) parseAssign(); match(','); }
      }
      return;
    }
    if (pk().k !== 'i') throw new Error(`Expected identifier in pattern, got "${String(pk().v)}"`);
    eat();
  }
  function parseParams(): void {
    eat('(');
    while (pk().v !== ')' && pk().k !== 'eof') { const rest = match('...'); parsePat(); if (!rest && match('=')) parseAssign(); match(','); }
    eat(')');
  }
  function parseArgs(): void { while (!match(')') && pk().k !== 'eof') { match('...'); parseAssign(); match(','); } }
  function parsePrimary(): void {
    const t = pk();
    if (t.k === 'n' || t.k === 's' || t.k === 'r') { pos += 1; return; }
    if (t.k === 'tpl') { pos += 1; for (const ex of t.e ?? []) parseProgramOrExpr(ex, true); return; }
    if (t.k === 'i') {
      if (t.v === 'function') {
        pos += 1; if (pk().v === '*') throw new Error('Generator functions are not supported');
        if (pk().k === 'i') pos += 1; parseParams(); parseBlock(); return;
      }
      if (pk(1).v === '=>') { pos += 2; if (pk().v === '{') parseBlock(); else parseAssign(); return; }
      pos += 1; return;
    }
    if (t.v === '(') {
      const save = pos;
      try { parseParams(); if (match('=>')) { if (pk().v === '{') parseBlock(); else parseAssign(); return; } pos = save; } catch { pos = save; }
      eat('('); parseAssign(); eat(')'); return;
    }
    if (match('[')) { while (!match(']') && pk().k !== 'eof') { match('...'); parseAssign(); match(','); } return; }
    if (match('{')) {
      while (!match('}') && pk().k !== 'eof') {
        if (match('...')) { parseAssign(); match(','); continue; }
        if (pk().k === 's' || pk().k === 'i' || pk().k === 'n') eat(); else { eat('['); parseAssign(); eat(']'); }
        if (match(':')) parseAssign(); match(',');
      }
      return;
    }
    throw new Error(`Unexpected token "${String(t.v ?? t.k)}"`);
  }
  function parsePostfix(): void {
    parsePrimary();
    for (;;) {
      if (match('.')) eat();
      else if (match('?.')) { if (match('(')) parseArgs(); else if (match('[')) { parseAssign(); eat(']'); } else eat(); }
      else if (match('[')) { parseAssign(); eat(']'); }
      else if (match('(')) parseArgs(); else if (pk().v === '++' || pk().v === '--') eat(); else break;
    }
  }
  function parseUnary(): void {
    const t = pk();
    if (t.k === 'i' && t.v === 'new') { pos += 1; parsePrimary(); while (match('.')) eat(); if (match('(')) parseArgs(); return; }
    if (t.v === 'delete') throw new Error('Deleting properties is not supported in motion preview');
    if (t.v === '!' || t.v === '-' || t.v === '+' || t.v === 'typeof' || t.v === 'void') { pos += 1; parseUnary(); return; }
    if (t.v === '++' || t.v === '--') { pos += 1; parseUnary(); return; }
    parsePostfix();
  }
  function parseBin(minP: number): void {
    parseUnary();
    while ((PREC[String(pk().v)] ?? 0) >= minP) { const op = String(eat().v); parseBin((PREC[op] ?? 0) + 1); }
  }
  function parseCond(): void { parseBin(1); if (match('?')) { parseAssign(); eat(':'); parseAssign(); } }
  function parseAssign(): void { parseCond(); const v = String(pk().v); if (v === '=' || v === '+=' || v === '-=' || v === '*=' || v === '/=') { pos += 1; parseAssign(); } }
  function parseBlock(): void { eat('{'); while (!match('}') && pk().k !== 'eof') { parseStmt(); semi(); } }
  function parseVar(): void { pos += 1; do { parsePat(); if (match('=')) parseAssign(); } while (match(',')); }
  function parseStmt(): void {
    semi();
    const t = pk();
    if (t.k === 'eof' || t.v === '}') return;
    if (t.v === '{') { parseBlock(); return; }
    if (t.v === 'var' || t.v === 'let' || t.v === 'const') { parseVar(); return; }
    if (t.v === 'function') {
      pos += 1;
      if (pk().v === '*') throw new Error('Generator functions are not supported');
      eat(); parseParams(); parseBlock(); return;
    }
    if (match('return')) { if (pk().v !== ';' && pk().v !== '}' && pk().k !== 'eof') parseAssign(); return; }
    if (match('throw')) { parseAssign(); return; }
    if (match('break') || match('continue')) return;
    if (match('if')) { eat('('); parseAssign(); eat(')'); parseStmt(); if (match('else')) parseStmt(); return; }
    if (match('while')) { eat('('); parseAssign(); eat(')'); parseStmt(); return; }
    if (match('for')) {
      eat('(');
      const save = pos;
      if (pk().v === 'let' || pk().v === 'const' || pk().v === 'var') {
        let isForOf = false, isForIn = false;
        try {
          pos += 1; parsePat();
          if (match('of')) isForOf = true;
          else if (match('in')) isForIn = true;
        } catch { pos = save; }
        if (isForIn) throw new Error('for..in loops are not supported in motion preview');
        if (isForOf) { parseAssign(); eat(')'); parseStmt(); return; }
        pos = save;
      }
      if (pk().v !== ';') {
        if (pk().v === 'let' || pk().v === 'const' || pk().v === 'var') parseVar();
        else parseAssign();
      }
      eat(';'); if (pk().v !== ';') parseAssign();
      eat(';'); if (pk().v !== ')') parseAssign();
      eat(')'); parseStmt(); return;
    }
    if (match('try')) {
      parseBlock();
      if (match('catch')) { if (match('(')) { eat(); eat(')'); } parseBlock(); }
      if (match('finally')) parseBlock();
      return;
    }
    parseAssign();
  }

  if (exprOnly) {
    if (pk().k !== 'eof') parseAssign();
    if (pk().k !== 'eof') throw new Error(`Unexpected token "${String(pk().v)}"`);
    return;
  }
  while (pk().k !== 'eof') { if (pk().v === '}') throw new Error('Unexpected token "}"'); parseStmt(); semi(); }
}

export function validatePreviewMotionScript(src: string): void {
  try {
    parseProgramOrExpr(src, false);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Unsupported syntax';
    throw new MotionImportError(
      'unsupported',
      `HyperFrames import: Script uses JavaScript syntax that is not supported in the Exec motion preview (${detail}).`,
    );
  }
}
