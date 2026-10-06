import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { repositoryRoot } from './build-execd-sidecars.mjs';

const execute = promisify(execFile);
const runner = path.join(repositoryRoot, 'scripts/build/desktop-signed-runner.sh');

test('ad-hoc development signs once, verifies and preserves executable arguments', {
  skip: process.platform !== 'darwin',
}, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'exec-ad-hoc-runner-'));
  try {
    const source = path.join(root, 'fixture.c');
    const binary = path.join(root, 'fixture');
    await writeFile(source, '#include <stdio.h>\nint main(int argc, char **argv) { if (argc > 1) puts(argv[1]); return 0; }\n');
    await execute('/usr/bin/cc', [source, '-o', binary]);
    const env = { ...process.env, EXEC_LOCAL_SIGNING_IDENTITY: '-', EXEC_ISOLATED_QA: '' };
    const first = await execute(runner, [binary, 'an argument with spaces'], { env });
    assert.equal(first.stdout.trim(), 'an argument with spaces');
    await execute('/usr/bin/codesign', ['--verify', '--strict', binary]);
    const signature = await execute('/usr/bin/codesign', ['--display', '--verbose=4', binary]);
    assert.match(signature.stderr, /^Identifier=com\.exec\.app$/m);
    assert.match(signature.stderr, /^Signature=adhoc$/m);
    await utimes(binary, 1, 1);
    const second = await execute(runner, [binary, 'second launch'], { env });
    assert.equal(second.stdout.trim(), 'second launch');
    assert.equal((await stat(binary)).mtimeMs, 1000);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
