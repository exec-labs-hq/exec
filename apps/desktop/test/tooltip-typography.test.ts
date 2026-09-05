import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const styles = readFileSync(
  new URL('../ui/styles/index.css', import.meta.url),
  'utf8',
);

test('shared Astryx tooltips use the compact Exec type step', () => {
  assert.match(
    styles,
    /\.astryx-tooltip\s*\{\s*--text-body-size: var\(--type-hint-size\);\s*--text-body-leading: var\(--type-hint-line-height\);\s*\}/s,
    'the tooltip component must override its body-sized default only within its own surface',
  );
});
