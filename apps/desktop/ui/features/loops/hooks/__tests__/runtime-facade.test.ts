import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const readHookSource = (path: string): string => readFileSync(resolve(testDirectory, path), 'utf8');

test('Loops runtime owns typed API and event boundaries without legacy IPC access', () => {
  for (const path of ['../useLoopsIndex.tsx', '../useLoopHealth.ts', '../useLoopRuns.ts']) {
    const source = readHookSource(path);
    expect(source).not.toContain('model/loop-types');
  }

  const index = readHookSource('../useLoopsIndex.tsx');
  expect(index).toContain("on('exec://loops-changed'");
  expect(index).toContain("on('exec://loop-run-changed'");
  expect(index).toContain('listener.then((off) => off())');

  const runs = readHookSource('../useLoopRuns.ts');
  expect(runs).toContain('createdAtMs: last.createdAtMs');
  expect(runs).toContain('id: last.id');
  expect(runs).toContain('appendRunPage(existing, next)');
});
