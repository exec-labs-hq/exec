import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const sharedDirectory = fileURLToPath(new URL('../ui/shared/', import.meta.url));

test('the retired root IPC forwarding facades are absent', () => {
  for (const name of ['ipc.ts', 'ipc-contracts.ts']) {
    assert.equal(existsSync(join(sharedDirectory, name)), false, `${name} must not be restored as a forwarding facade`);
  }
});
