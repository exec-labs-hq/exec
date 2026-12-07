import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import { describeExit, startDaemon } from './smoke-oss-process.mjs';

test('describeExit puts the exit code and what the daemon printed in one line', () => {
  assert.equal(describeExit({ exit: { code: 1 }, stderrTail: ' dyld: Library not loaded\n' }), '1; stderr: dyld: Library not loaded');
  assert.equal(describeExit({ exit: { signal: 'SIGKILL' }, stderrTail: '' }), 'SIGKILL');
});

test('a daemon that fails at startup leaves its stderr on the state, bounded', async () => {
  const script = path.join(import.meta.dirname, '.fixture-fail.sh');
  const { writeFileSync, rmSync, chmodSync } = await import('node:fs');
  writeFileSync(script, '#!/bin/sh\nprintf "boom %.0s" $(seq 1 2000) >&2\nexit 7\n');
  chmodSync(script, 0o755);
  try {
    const daemon = startDaemon(script, '/tmp', '/tmp');
    await new Promise((resolve) => daemon.child.once('close', resolve));
    assert.equal(daemon.exit.code, 7);
    assert.ok(daemon.stderrTail.includes('boom'));
    assert.ok(daemon.stderrTail.length <= 4096);
  } finally {
    rmSync(script, { force: true });
  }
});
