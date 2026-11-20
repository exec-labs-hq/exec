import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const TIMELINE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

function sourcesUnder(dir: string): string[] {
  if (!statSync(dir).isDirectory()) return [dir];
  return readdirSync(dir).flatMap((name) => {
    if (name === '__tests__') return [];
    return sourcesUnder(join(dir, name));
  });
}

function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const TOKEN_GUARDS: [string, RegExp][] = [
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

describe('timeline UI design system, copy, and strict sub-category modularity guard', () => {
  const files = sourcesUnder(TIMELINE_DIR)
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .map((file) => {
      const raw = readFileSync(file, 'utf8');
      const lines = raw.split('\n').length - Number(raw.endsWith('\n'));
      return {
        name: relative(TIMELINE_DIR, file).split('\\').join('/'),
        lines,
        raw,
        code: withoutComments(raw),
      };
    });

  it('includes all required SL07 timeline modules', () => {
    const names = new Set(files.map((f) => f.name));
    for (const required of [
      'model/layout.ts',
      'model/timeline-state.ts',
      'model/timeline-selectors.ts',
      'model/visible-range.ts',
      'model/snap.ts',
      'model/ops-builders.ts',
      'components/TrackList.tsx',
      'components/TrackRow.tsx',
      'components/TrackHeader.tsx',
      'components/ClipLayer.tsx',
      'components/ClipView.tsx',
      'components/ClipCanvas.tsx',
      'components/Ruler.tsx',
      'components/Playhead.tsx',
      'components/SnapGuide.tsx',
      'components/AssetsTray.tsx',
      'components/ClipInspector.tsx',
      'components/TrackInspector.tsx',
      'components/ProjectInspector.tsx',
      'components/TransitionMenu.tsx',
      'components/PlayerPopout.tsx',
      'components/BlockGallery.tsx',
      'components/MotionInspector.tsx',
      'components/MotionParamField.tsx',
      'components/export/ExportButton.tsx',
      'components/export/ExportPanel.tsx',
      'components/export/ExportProgress.tsx',
      'components/export/ExportViewer.tsx',
      'model/export-options.ts',
      'model/add-to-timeline.ts',
      'model/drop-insert.ts',
      'model/motion-gallery.ts',
      'runtime/useDebouncedMotionParams.ts',
      'runtime/usePlayhead.ts',
      'runtime/useTimelineEdit.ts',
      'runtime/useTimelineKeys.ts',
    ]) {
      expect(names.has(required), `Missing ${required}`).toBe(true);
    }
  });

  for (const [rule, pattern] of TOKEN_GUARDS) {
    it(`enforces Astryx/canvas token discipline: no ${rule}`, () => {
      expect(files.filter((f) => pattern.test(f.code)).map((f) => f.name)).toEqual([]);
    });
  }

  it('contains zero U+2014 em dashes across code and comments', () => {
    expect(files.filter((f) => f.raw.includes('\u2014')).map((f) => f.name)).toEqual([]);
  });

  it('contains zero forbidden copy words in UI components and models', () => {
    const uiFiles = files.filter((f) => !f.name.endsWith('usePlayerHandle.ts'));
    expect(uiFiles.filter((f) => FORBIDDEN_COPY.test(f.code)).map((f) => f.name)).toEqual([]);
  });

  it('enforces model/*.ts < 100L, runtime/*.ts < 200L, and components/*.tsx < 200L', () => {
    const violations: string[] = [];
    for (const f of files) {
      if (f.name.startsWith('model/') && f.lines >= 100) {
        violations.push(`${f.name} (${f.lines}L >= 100L)`);
      } else if (f.name.startsWith('runtime/') && f.lines >= 200) {
        violations.push(`${f.name} (${f.lines}L >= 200L)`);
      } else if (f.name.startsWith('components/') && f.lines >= 200) {
        violations.push(`${f.name} (${f.lines}L >= 200L)`);
      }
    }
    expect(violations).toEqual([]);
  });
});
