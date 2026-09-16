import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('draft model logic depends only on final feature contracts', () => {
  for (const file of [
    'describe-loop.ts',
    'loop-template-types.ts',
    'loop-template-data.ts',
    'loop-templates.ts',
    'schedule-preview.ts',
  ]) {
    const source = readFileSync(`ui/features/loops/model/${file}`, 'utf8');
    expect(source).not.toContain('model/loop-types');
    expect(source).not.toContain('console/loops');
  }
});
