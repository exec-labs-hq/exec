import { lineAtOffset } from './types.js';

export interface ScannedAttr {
  readonly name: string; readonly rawName: string; readonly value: string; readonly line: number;
}

export interface ScannedTag {
  readonly name: string; readonly attrs: readonly ScannedAttr[];
  readonly selfClosing: boolean; readonly inSvg: boolean; readonly depth: number; readonly line: number;
}

export interface ScannedBlock {
  readonly content: string; readonly line: number; readonly inSvg: boolean;
  readonly closed: boolean; readonly start: number; readonly end: number; readonly attrs: readonly ScannedAttr[];
}

export interface ScannedMotionHtml {
  readonly tags: readonly ScannedTag[];
  readonly styles: readonly ScannedBlock[];
  readonly scripts: readonly ScannedBlock[];
  readonly maxDepth: number;
  readonly maxDepthLine: number;
  readonly unclosedCommentLine: number | null;
}

const VOID_HTML_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr', 'frame',
]);

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  colon: ':', tab: '\t', newline: '\n', nbsp: ' ',
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z0-9]+));?/gi, (full, dec?: string, hex?: string, named?: string) => {
    if (dec !== undefined) {
      const cp = Number.parseInt(dec, 10);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    if (hex !== undefined) {
      const cp = Number.parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    return NAMED_ENTITIES[(named ?? '').toLowerCase()] ?? full;
  });
}

export function normalizeUrlForSchemeCheck(raw: string): string {
  const decoded = decodeHtmlEntities(raw);
  let out = '';
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) continue;
    out += decoded[i]!;
  }
  return out;
}

export function extractAttrUrls(attrName: string, rawValue: string): string[] {
  if (attrName === 'srcset' || attrName === 'imagesrcset') {
    return rawValue
      .split(',')
      .map((part) => part.trim().split(/\s+/)[0] ?? '')
      .filter((u) => u.length > 0);
  }
  if (attrName === 'values') {
    return rawValue
      .split(';')
      .map((part) => part.trim())
      .filter((u) => u.length > 0);
  }
  return [rawValue];
}

export function decodeCssEscapes(css: string): string {
  return css.replace(/\\([0-9a-f]{1,6})\s?|\\([^\r\n])/gi, (_m, hex?: string, ch?: string) => {
    if (hex !== undefined) {
      const cp = Number.parseInt(hex, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    return ch ?? '';
  });
}

export function extractCssUrls(css: string): string[] {
  const clean = decodeCssEscapes(css.replace(/\/\*[\s\S]*?\*\//g, ''));
  const urls: string[] = [];
  const re = /\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']*))\s*\)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(clean)) !== null) {
    const u = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (u) urls.push(u);
  }
  return urls;
}

export function stripJsCommentsAndStrings(code: string): { stripped: string; literals: Array<{ text: string; offset: number }> } {
  const literals: Array<{ text: string; offset: number }> = [];
  let out = '';
  let i = 0;
  while (i < code.length) {
    const ch = code[i]!;
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      while (i < code.length && code[i] !== '\n') { out += ' '; i += 1; }
      continue;
    }
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) {
        out += code[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < code.length) { out += '  '; i += 2; }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      const start = i;
      let text = '';
      out += ' ';
      i += 1;
      while (i < code.length && code[i] !== quote) {
        if (code[i] === '\\' && i + 1 < code.length) {
          text += code.slice(i, i + 2);
          out += '  ';
          i += 2;
          continue;
        }
        text += code[i]!;
        out += code[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < code.length) { out += ' '; i += 1; }
      literals.push({ text, offset: start });
      continue;
    }
    out += ch;
    i += 1;
  }
  return { stripped: out, literals };
}

function findHtml5TagEnd(html: string, startAfterLt: number): number {
  let state: 'name' | 'idle' | 'afterEq' | 'unquoted' | 'quoted' = 'name';
  let quote = '';
  let i = startAfterLt;
  while (i < html.length) {
    const ch = html[i]!;
    if (state === 'quoted') {
      if (ch === quote) state = 'idle';
    } else if (ch === '>') {
      return i;
    } else if (state === 'name') {
      if (/\s/.test(ch)) state = 'idle';
    } else if (state === 'idle') {
      if (ch === '=') state = 'afterEq';
    } else if (state === 'afterEq') {
      if (ch === '"' || ch === "'") { quote = ch; state = 'quoted'; }
      else if (!/\s/.test(ch)) state = 'unquoted';
    } else if (state === 'unquoted') {
      if (/\s/.test(ch)) state = 'idle';
    }
    i += 1;
  }
  return html.length;
}

function parseAttributes(rawAttrs: string, source: string, baseOffset: number): ScannedAttr[] {
  const attrs: ScannedAttr[] = [];
  let i = 0;
  while (i < rawAttrs.length) {
    while (i < rawAttrs.length && /[\s/]/.test(rawAttrs[i]!)) i += 1;
    if (i >= rawAttrs.length) break;
    const attrOffset = i;
    while (i < rawAttrs.length && !/[\s=/>]/.test(rawAttrs[i]!)) i += 1;
    const rawName = rawAttrs.slice(attrOffset, i);
    if (!rawName) { i += 1; continue; }
    while (i < rawAttrs.length && /\s/.test(rawAttrs[i]!)) i += 1;
    let value = '';
    if (rawAttrs[i] === '=') {
      i += 1;
      while (i < rawAttrs.length && /\s/.test(rawAttrs[i]!)) i += 1;
      const q = rawAttrs[i];
      if (q === '"' || q === "'") {
        i += 1;
        const vStart = i;
        while (i < rawAttrs.length && rawAttrs[i] !== q) i += 1;
        value = rawAttrs.slice(vStart, i);
        if (i < rawAttrs.length) i += 1;
      } else {
        const vStart = i;
        while (i < rawAttrs.length && !/\s/.test(rawAttrs[i]!)) i += 1;
        value = rawAttrs.slice(vStart, i);
      }
    }
    attrs.push({ name: rawName.toLowerCase(), rawName, value, line: lineAtOffset(source, baseOffset + attrOffset) });
  }
  return attrs;
}

export function scanMotionHtml(html: string): ScannedMotionHtml {
  const tags: ScannedTag[] = [];
  const styles: ScannedBlock[] = [];
  const scripts: ScannedBlock[] = [];
  const stack: string[] = [];
  let maxDepth = 0;
  let maxDepthLine = 1;
  let unclosedCommentLine: number | null = null;
  let sawTopTemplate = false;
  let i = 0;

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    if (html.startsWith('<!--', lt)) {
      if (html.startsWith('<!-->', lt)) { i = lt + 5; continue; }
      if (html.startsWith('<!--->', lt)) { i = lt + 6; continue; }
      const endComment = html.indexOf('-->', lt + 4);
      if (endComment === -1) {
        unclosedCommentLine = lineAtOffset(html, lt);
        break;
      }
      i = endComment + 3;
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const gt = html.indexOf('>', lt + 2);
      i = gt === -1 ? html.length : gt + 1;
      continue;
    }

    const gt = findHtml5TagEnd(html, lt + 1);
    const inside = html.slice(lt + 1, gt);
    const closeMatch = /^\s*\/\s*([A-Za-z0-9:_-]+)/.exec(inside);
    if (closeMatch) {
      const closeName = (closeMatch[1] ?? '').toLowerCase();
      for (let s = stack.length - 1; s >= 0; s -= 1) {
        if (stack[s] === closeName) { stack.length = s; break; }
      }
      i = gt + 1;
      continue;
    }

    const openMatch = /^\s*([A-Za-z][A-Za-z0-9:_-]*)([\s\S]*)$/.exec(inside);
    if (!openMatch) { i = gt + 1; continue; }
    const tagName = (openMatch[1] ?? '').toLowerCase();
    const rest = openMatch[2] ?? '';
    const inSvg = stack.includes('svg') || tagName === 'svg';
    const isForeign = inSvg || stack.includes('math') || tagName === 'math';
    const selfClosing = tagName !== 'script' && tagName !== 'style' && (VOID_HTML_TAGS.has(tagName) || (isForeign && /\/\s*$/.test(rest)));
    const isOuterTemplate = tagName === 'template' && stack.length === 0 && !sawTopTemplate;
    if (isOuterTemplate) sawTopTemplate = true;
    const attrSlice = isForeign ? rest.replace(/\/\s*$/, '') : rest;
    const attrBase = lt + 1 + (openMatch[0].length - rest.length);
    const attrs = parseAttributes(attrSlice, html, attrBase);
    const nextDepth = isOuterTemplate ? 0 : stack.length + 1;
    const tagLine = lineAtOffset(html, lt);

    if (!isOuterTemplate && nextDepth > maxDepth) {
      maxDepth = nextDepth;
      maxDepthLine = tagLine;
    }
    tags.push({ name: tagName, attrs, selfClosing, inSvg, depth: nextDepth, line: tagLine });

    if (tagName === 'script' || tagName === 'style') {
      const closeRe = new RegExp(`<\\/\\s*${tagName}\\b[^>]*>`, 'gi');
      closeRe.lastIndex = gt + 1;
      const closeHit = closeRe.exec(html);
      const contentEnd = closeHit ? closeHit.index : html.length;
      const end = closeHit ? closeHit.index + closeHit[0].length : html.length;
      const block: ScannedBlock = { content: html.slice(gt + 1, contentEnd), line: lineAtOffset(html, gt + 1), inSvg: stack.includes('svg'), closed: Boolean(closeHit), start: lt, end, attrs };
      if (tagName === 'style') styles.push(block);
      else scripts.push(block);
      i = end;
      continue;
    }

    if (!selfClosing && !isOuterTemplate) stack.push(tagName);
    i = gt + 1;
  }

  return { tags, styles, scripts, maxDepth, maxDepthLine, unclosedCommentLine };
}
