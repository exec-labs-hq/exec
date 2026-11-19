import { expect, test } from 'vitest';
import { reviewPatchLines } from '../model/patch-lines.js';

test('maps added, removed and context lines across hunks while excluding metadata', () => {
  const lines = reviewPatchLines(
    '--- a/file.ts\n+++ b/file.ts\n@@ -2,2 +2,2 @@\n-old\n+new\n context\n@@ -20 +25 @@\n-last\n+next\n\\ No newline at end of file',
  );
  const positions = lines.filter((line) => line.side).map((line) => [line.text, line.side, line.oldLine, line.newLine]);
  expect(positions).toEqual([
    ['-old', 'LEFT', 2, null],
    ['+new', 'RIGHT', null, 2],
    [' context', 'RIGHT', 3, 3],
    ['-last', 'LEFT', 20, null],
    ['+next', 'RIGHT', null, 25],
  ]);
});
