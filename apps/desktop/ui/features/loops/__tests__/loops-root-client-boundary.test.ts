import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const rootSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../screens/LoopsRoot.tsx'),
  'utf8',
);
const controllerSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../hooks/useLoopsRootController.ts'),
  'utf8',
);
const actionSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../hooks/useLoopActions.ts'),
  'utf8',
);

test('LoopsRoot orchestration remains feature-owned after typed-client cutover', () => {
  expect(rootSource).not.toContain('model/loop-types');
  expect(rootSource).toContain('useLoopsRootController');
  expect(controllerSource).not.toContain('model/loop-types');
  expect(controllerSource).toContain("from '../api.js'");
  for (const command of [
    'loopAttentionAcknowledge',
    'loopCreate',
    'loopDelete',
    'loopRunRetry',
    'loopRunStart',
    'loopRunStop',
    'loopSyncRetry',
    'loopUpdate',
  ]) {
    expect(controllerSource).toContain(command);
  }
  expect(controllerSource).toContain('useLoopActions');
  expect(controllerSource).toContain('crypto.randomUUID()');
  expect(actionSource).not.toContain('model/loop-types');
  expect(actionSource).toContain('loopRunLocation');
});
