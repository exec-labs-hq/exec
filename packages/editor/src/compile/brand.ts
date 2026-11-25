import type { BrandFont, TimelineBrand } from '../model/plan.js';
import type { SourceRef } from '../model/types.js';
import type { MediaUse } from './compile.js';

export function round6(value: number): number {
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return rounded === 0 ? 0 : rounded;
}

export function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeSingleQuotedAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/'/g, '&#39;');
}

export function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function sanitizeTokenSlug(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9_-]/g, '-');
  return cleaned || 'default';
}

const CSS_STRING_ESCAPE_MAP: Readonly<Record<string, string>> = {
  '\\': '\\\\',
  '"': '\\"',
  "'": '\\27 ',
  '(': '\\28 ',
  ')': '\\29 ',
  ';': '\\3b ',
  '{': '\\7b ',
  '}': '\\7d ',
  '<': '\\3c ',
  '>': '\\3e ',
};

export function escapeCssDoubleQuoted(value: string): string {
  return value
    .replace(/[\p{Cc}\u2028\u2029]/gu, '')
    .replace(/[\\"')({};<>]/gu, (ch) => CSS_STRING_ESCAPE_MAP[ch] ?? ch);
}

function isSafeCssDeclarationValue(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 160 &&
    !/[;{}<>\\\r\n\f\u2028\u2029]|url\s*\(|@import\b/iu.test(value)
  );
}

function fontFormatForExt(ext: string): string {
  const lower = ext.trim().toLowerCase();
  if (lower === 'woff2') return 'woff2';
  if (lower === 'woff') return 'woff';
  if (lower === 'otf') return 'opentype';
  return 'truetype';
}

function sortBrandFonts(fonts: readonly BrandFont[]): BrandFont[] {
  return [...fonts].sort((a, b) => {
    if (a.family !== b.family) return a.family < b.family ? -1 : 1;
    if (a.hash !== b.hash) return a.hash < b.hash ? -1 : 1;
    return a.ext < b.ext ? -1 : a.ext > b.ext ? 1 : 0;
  });
}

export interface BrandStyleOutput {
  css: string;
  fontRefs: SourceRef[];
}

export function buildBrandStyles(
  brand: TimelineBrand,
  resolveMedia: (source: SourceRef, use: MediaUse) => string,
): BrandStyleOutput {
  const blocks: string[] = [];
  const fontRefs: SourceRef[] = [];

  for (const font of sortBrandFonts(brand.fonts)) {
    const ref: SourceRef = { hash: font.hash, ext: font.ext };
    fontRefs.push(ref);
    const url = resolveMedia(ref, 'media');
    const format = fontFormatForExt(font.ext);
    blocks.push(
      `    @font-face {\n      font-family: "${escapeCssDoubleQuoted(font.family)}";\n      src: url("${escapeCssDoubleQuoted(url)}") format("${format}");\n      font-display: block;\n    }`,
    );
  }

  const colorKeys = Object.keys(brand.colors).sort();
  const varLines: string[] = [];
  for (const key of colorKeys) {
    const rawVal = brand.colors[key];
    if (typeof rawVal !== 'string' || !isSafeCssDeclarationValue(rawVal.trim())) continue;
    varLines.push(`      --brand-${sanitizeTokenSlug(key)}: ${rawVal.trim()};`);
  }
  if (varLines.length > 0) {
    blocks.push(`    :root {\n${varLines.join('\n')}\n    }`);
  }

  return {
    css: blocks.join('\n'),
    fontRefs,
  };
}
