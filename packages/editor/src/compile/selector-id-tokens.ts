/**
 * Licensed under the Apache License, Version 2.0 (the "License");
 * adapted from @hyperframes/core@0.9.46 (packages/core/src/compiler/selectorIdTokens.ts).
 *
 * Shared low-level scanner: walk a CSS selector and replace whole-token
 * `#id` occurrences that sit outside quotes and attribute-selector brackets.
 *
 * Extracted from `compositionScoping.ts`'s authored-root-id rewrite (the
 * original, single-id version of this scan) so `svgIdNamespacing.ts` can
 * reuse the exact same quote/bracket-tracking logic for its many-id rewrite
 * instead of a second, drifting copy of the same state machine.
 */

function isNameChar(char: string | undefined): char is string {
  if (!char) return false;
  return /[\w-]/.test(char) || char.charCodeAt(0) >= 0x80;
}

function isCssWhitespace(char: string | undefined): boolean {
  return char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f';
}

const HEX_ESCAPE_RE = /^[0-9a-fA-F]{1,6}/;

function sanitizeCodePoint(codePoint: number): number {
  const isSurrogate = codePoint >= 0xd800 && codePoint <= 0xdfff;
  return codePoint === 0 || codePoint > 0x10ffff || isSurrogate ? 0xfffd : codePoint;
}

function skipEscapeWhitespace(text: string, index: number): number {
  if (text[index] === '\r' && text[index + 1] === '\n') return index + 2;
  return isCssWhitespace(text[index]) ? index + 1 : index;
}

function consumeCssEscape(text: string, index: number): { value: string; end: number } | null {
  const next = text[index + 1];
  if (next === undefined || /[\n\r\f]/.test(next)) return null;
  const hex = HEX_ESCAPE_RE.exec(text.slice(index + 1, index + 7));
  if (!hex) return { value: next, end: index + 2 };
  const codePoint = sanitizeCodePoint(Number.parseInt(hex[0], 16));
  return {
    value: String.fromCodePoint(codePoint),
    end: skipEscapeWhitespace(text, index + 1 + hex[0].length),
  };
}

function startsCssIdentifier(text: string, start: number): boolean {
  const isStart = (char: string | undefined) => isNameChar(char) && !/[0-9-]/.test(char);
  const escape = (index: number) => text[index] === '\\' && consumeCssEscape(text, index) !== null;
  if (text[start] === '-') {
    return text[start + 1] === '-' || isStart(text[start + 1]) || escape(start + 1);
  }
  return isStart(text[start]) || escape(start);
}

export function decodeCssIdentifierAt(
  text: string,
  start: number,
): { value: string; end: number } | null {
  if (!startsCssIdentifier(text, start)) return null;
  let index = start;
  let value = '';
  while (index < text.length) {
    const char = text[index]!;
    if (char === '\\') {
      const escape = consumeCssEscape(text, index);
      if (!escape) break;
      value += escape.value;
      index = escape.end;
      continue;
    }
    if (!isNameChar(char)) break;
    value += char;
    index += 1;
  }
  return index === start ? null : { value, end: index };
}

const CODE_UNIT_HYPHEN = 0x2d;

function isDigitCodeUnit(codeUnit: number): boolean {
  return codeUnit >= 0x30 && codeUnit <= 0x39;
}

function isPlainNameCodeUnit(codeUnit: number): boolean {
  return (
    codeUnit >= 0x80 ||
    codeUnit === CODE_UNIT_HYPHEN ||
    codeUnit === 0x5f ||
    isDigitCodeUnit(codeUnit) ||
    (codeUnit >= 0x41 && codeUnit <= 0x5a) ||
    (codeUnit >= 0x61 && codeUnit <= 0x7a)
  );
}

function needsHexEscape(value: string, index: number): boolean {
  const codeUnit = value.charCodeAt(index);
  if ((codeUnit >= 0x01 && codeUnit <= 0x1f) || codeUnit === 0x7f) return true;
  if (!isDigitCodeUnit(codeUnit)) return false;
  return index === 0 || (index === 1 && value.charCodeAt(0) === CODE_UNIT_HYPHEN);
}

export function escapeCssIdentifier(value: string): string {
  let result = '';
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    const char = value[index]!;
    if (codeUnit === 0) result += '\uFFFD';
    else if (needsHexEscape(value, index)) result += `\\${codeUnit.toString(16)} `;
    else if (index === 0 && value.length === 1 && codeUnit === CODE_UNIT_HYPHEN) result += `\\${char}`;
    else if (isPlainNameCodeUnit(codeUnit)) result += char;
    else result += `\\${char}`;
  }
  return result;
}

export function escapeCssAttributeValue(value: string): string {
  return Array.from(value, (char) => {
    const code = char.charCodeAt(0);
    if (code === 0) return '\uFFFD';
    if (code < 0x20 || code === 0x7f) return `\\${code.toString(16)} `;
    return char === '"' || char === '\\' ? `\\${char}` : char;
  }).join('');
}

const GUARDED_SELECTOR_SEGMENT_RE =
  /\/\*(?:[^*]|\*(?!\/))*\*\/|\\(?:[0-9a-fA-F]{1,6}(?:\r\n|[ \t\r\n\f])?|[\s\S])|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|\[(?:\/\*(?:[^*]|\*(?!\/))*\*\/|\\[\s\S]|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|[^\]"'\\/]|\/(?!\*))*\]/g;

function markUnguardedOffsets(selector: string): boolean[] {
  const mask = new Array<boolean>(selector.length).fill(true);
  for (const match of selector.matchAll(GUARDED_SELECTOR_SEGMENT_RE)) {
    const start = match.index;
    mask.fill(false, start, start + match[0].length);
  }
  return mask;
}

export function replaceSelectorIdTokens(
  selector: string,
  candidateIds: readonly string[],
  resolveReplacement: (matchedId: string) => string,
): string {
  if (candidateIds.length === 0 || !selector.includes('#')) return selector;
  const candidates = new Set(candidateIds);
  const unguarded = markUnguardedOffsets(selector);

  let result = '';
  let index = 0;
  while (index < selector.length) {
    const token =
      unguarded[index] && selector[index] === '#'
        ? decodeCssIdentifierAt(selector, index + 1)
        : null;
    if (token && candidates.has(token.value)) {
      result += resolveReplacement(token.value);
      index = token.end;
    } else {
      result += selector[index];
      index += 1;
    }
  }
  return result;
}
