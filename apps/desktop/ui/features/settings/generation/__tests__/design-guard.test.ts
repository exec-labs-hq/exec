/**
 * Design-system, modularity, and copy guard for the Generation settings surfaces.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const GENERATION_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

function sourcesUnder(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).flatMap((name) => {
    if (name === '__tests__') return [];
    return sourcesUnder(join(path, name));
  });
}

/** Source with comments removed, so rules apply to code and user-facing copy. */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const files = sourcesUnder(GENERATION_DIR)
  .filter((file) => /\.(ts|tsx)$/.test(file))
  .map((file) => {
    const raw = readFileSync(file, 'utf8');
    return {
      name: relative(GENERATION_DIR, file),
      lines: raw.split('\n').length,
      code: withoutComments(raw),
    };
  });

const TOKEN_GUARDS: [string, RegExp][] = [
  ['raw hex color', /#[0-9a-fA-F]{3,8}\b(?![\w-])/],
  ['raw rgb/hsl/oklch color', /\b(?:rgba?|hsla?|oklch)\(/],
  ['arbitrary Tailwind bracket value', /\b(?:[whpm]|size|min-[wh]|max-[wh]|top|right|bottom|left|inset|gap|rounded|shadow|duration|text|font|leading|tracking)-\[/],
  ['non-Astryx border radius utility', /\brounded-(?:md|lg|xl|2xl)\b/],
  ['hardcoded Tailwind duration utility', /\bduration-(?:150|200|300)\b/],
  ['direct @astryxdesign/core/Token import', /@astryxdesign\/core\/Token\b/],
];
const FORBIDDEN_COPY = /\b(?:sidecar|local service|handshake|transport|rejected|bridge|IPC)\b/i;

describe('generation settings surfaces', () => {
  it('covers all generation settings source files', () => {
    expect(files.length).toBeGreaterThanOrEqual(5);
  });

  for (const [rule, pattern] of TOKEN_GUARDS) {
    it(`enforces Astryx token discipline: no ${rule}`, () => {
      expect(files.filter((f) => pattern.test(f.code)).map((f) => f.name)).toEqual([]);
    });
  }

  it('contains no em dash', () => {
    expect(files.filter((f) => f.code.includes('\u2014')).map((f) => f.name)).toEqual([]);
  });

  it('uses no forbidden jargon in anything a person can read', () => {
    expect(files.filter((f) => FORBIDDEN_COPY.test(f.code)).map((f) => f.name)).toEqual([]);
  });

  it('keeps every file strictly under the 300-line modularity limit', () => {
    expect(files.filter((f) => f.lines >= 300).map((f) => `${f.name} (${f.lines}L)`)).toEqual([]);
  });
});
