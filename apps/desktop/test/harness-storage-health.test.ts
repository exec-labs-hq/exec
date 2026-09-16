import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const rootStateSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleRootState.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(
  new URL('../ui/features/conversations/public.ts', import.meta.url),
  'utf8',
);
const storageHealthSource = readFileSync(
  new URL('../ui/features/conversations/hooks/useHarnessStorageHealth.ts', import.meta.url),
  'utf8',
);

test('Harness storage health has one final typed event owner with teardown', () => {
  assert.match(rootStateSource, /\{ useHarnessStorageHealth \}/);
  assert.match(rootStateSource, /from '\.\.\/\.\.\/\.\.\/\.\.\/features\/conversations\/public\.js'/);
  assert.match(rootStateSource, /const storageHealth = useHarnessStorageHealth\(\);/);
  assert.doesNotMatch(rootStateSource, /onHarnessStorageHealth|setStorageHealth/);
  assert.match(publicPortSource, /useHarnessStorageHealth.*hooks\/useHarnessStorageHealth/);
  assert.match(storageHealthSource, /from '\.\.\/\.\.\/\.\.\/platform\/tauri\/harness\/events\.js';/);
  assert.doesNotMatch(storageHealthSource, /shared\/ipc/);
  assert.match(storageHealthSource, /useState<HarnessStorageHealthState>\('healthy'\)/);
  assert.match(storageHealthSource, /onHarnessStorageHealth\(setStorageHealth\)/);
  assert.match(storageHealthSource, /return \(\) => \{\s+active = false;\s+unlisten\?\.\(\);\s+\};/);
});
