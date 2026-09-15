import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (pathname: string): string => readFileSync(new URL(pathname, import.meta.url), 'utf8');

const recovery = read('../ui/console/ExecRecovery.tsx');
const consoleMain = read('../ui/console/main.tsx');
const events = read('../ui/shared/events.ts');

test('a protocol mismatch offers only the approved full-app restart recovery', () => {
  assert.match(events, /'incompatible'/);
  assert.match(recovery, /state: 'recovering' \| 'unavailable' \| 'incompatible'/);
  assert.match(recovery, /'Update Exec to continue'/);
  assert.match(recovery, /label="Restart Exec"/);
  assert.match(
    recovery,
    /incompatible \? \(\s*<Button label="Restart Exec" variant="primary" clickAction=\{onRestart\} \/>\s*\) :/,
  );
  assert.match(consoleMain, /const coreIncompatible = health\.core\?\.state === 'incompatible'/);
  assert.match(consoleMain, /onRestart=\{restartExec\}/);
});
