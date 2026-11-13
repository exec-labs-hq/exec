import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const read = (relative: string): string => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('board text uses a paper halo token in both themes so strokes cannot cut through letters', () => {
  const board = read('../board.css');
  const theme = read('../index.css');
  expect(board).toMatch(/text-shadow:\s*var\(--board-text-halo\)\s*;/);
  const dark = theme.slice(theme.indexOf(':root {'), theme.indexOf(":root[data-theme='light']"));
  const light = theme.slice(theme.indexOf(":root[data-theme='light']"), theme.indexOf('@theme'));
  for (const rules of [dark, light]) {
    expect(rules).toMatch(/--board-text-halo:\s*0 0 2px var\(--board-paper\),\s*0 0 4px var\(--board-paper\),\s*0 0 6px var\(--board-paper\)\s*;/);
  }
});
