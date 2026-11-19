/**
 * Design-system, sentence-case typography, modularity, and copy guard for the
 * Workspace Changes / Source Control right-sidebar surfaces.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SOURCE_CONTROL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const RIGHT_PANEL_CHANGES = join(
  SOURCE_CONTROL_DIR,
  '../right-panel/WorkspaceRightPanelChanges.tsx',
);

function sourcesUnder(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).flatMap((name) => {
    if (name === '__tests__') return [];
    return sourcesUnder(join(path, name));
  });
}

const files = [...sourcesUnder(SOURCE_CONTROL_DIR), RIGHT_PANEL_CHANGES]
  .filter((file) => /\.(ts|tsx)$/.test(file))
  .map((file) => {
    const raw = readFileSync(file, 'utf8');
    return {
      name: relative(SOURCE_CONTROL_DIR, file),
      lines: raw.split('\n').length - Number(raw.endsWith('\n')),
      code: raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1'),
    };
  });

const TOKEN_GUARDS: ReadonlyArray<[string, RegExp]> = [
  ['uppercase type-hint utility', /\btype-hint\b/],
  ['forced CSS uppercase class', /\buppercase\b/],
  ['raw hex color', /#[0-9a-fA-F]{3,8}\b(?![\w-])/],
  ['raw rgb/hsl/oklch color', /\b(?:rgba?|hsla?|oklch)\(/],
  [
    'arbitrary Tailwind bracket value',
    /\b(?:[whpm]|size|min-[wh]|max-[wh]|top|right|bottom|left|inset|gap|rounded|shadow|duration|text|font|leading|tracking)-\[/,
  ],
  ['non-Astryx border radius utility', /\brounded-(?:md|lg|xl|2xl)\b/],
  ['hardcoded Tailwind duration utility', /\bduration-(?:150|200|300)\b/],
  ['direct @astryxdesign/core/Token import', /@astryxdesign\/core\/Token\b/],
];

const FORBIDDEN_COPY = /\b(?:sidecar|local service|handshake|transport|rejected|bridge|IPC)\b/i;

describe('workspace changes & source-control design system guard', () => {
  it('covers every source-control file and WorkspaceRightPanelChanges', () => {
    expect(files.length).toBeGreaterThanOrEqual(25);
  });

  for (const [rule, pattern] of TOKEN_GUARDS) {
    it(`enforces Astryx & sentence-case discipline: no ${rule}`, () => {
      expect(files.filter((file) => pattern.test(file.code)).map((file) => file.name)).toEqual([]);
    });
  }

  it('contains no em dash', () => {
    expect(files.filter((file) => file.code.includes('\u2014')).map((file) => file.name)).toEqual(
      [],
    );
  });

  it('uses no forbidden internal jargon in user-facing copy', () => {
    expect(
      files.filter((file) => FORBIDDEN_COPY.test(file.code)).map((file) => file.name),
    ).toEqual([]);
  });

  it('keeps every file strictly under the 300-line modularity limit', () => {
    expect(
      files.filter((file) => file.lines >= 300).map((file) => `${file.name} (${file.lines}L)`),
    ).toEqual([]);
  });
});
