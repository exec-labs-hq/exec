import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('Project deletion uses the shared destructive dialog', () => {
  const source = readFileSync(new URL('../ui/console/main.tsx', import.meta.url), 'utf8');

  assert.doesNotMatch(source, /window\.confirm\(`Delete/);
  assert.match(source, /title="Delete this Project\?"/);
  assert.match(source, /actionLabel="Delete Project"/);
  assert.match(source, /actionVariant="destructive"/);
});
