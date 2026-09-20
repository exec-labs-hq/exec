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
test('LoopsRoot keeps schedule definitions on the Goal contract', () => {
  expect(rootSource).not.toContain('model/loop-types');
  expect(rootSource).toContain('useLoopsRootController');
  expect(controllerSource).not.toContain('model/loop-types');
  expect(controllerSource).toContain("from '../api.js'");
  expect(controllerSource).toContain('goalScheduleCreate');
  expect(controllerSource).toContain('goalScheduleUpdate');
  expect(controllerSource).toContain('goalScheduleArchive');
  expect(controllerSource).not.toContain('useLoopActions');
});
