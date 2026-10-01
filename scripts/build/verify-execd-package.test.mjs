import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { packagePaths, parseArguments, verifyDaemonLifecycle } from './verify-execd-package.mjs';

test('package verification requires an app and one supported architecture', () => {
  assert.deepEqual(
    parseArguments(['--app', '/Applications/Exec.app', '--architecture', 'arm64', '--require-signature']),
    { app: '/Applications/Exec.app', architecture: 'arm64', requireSignature: true },
  );
  assert.throws(() => parseArguments(['--app', '/Applications/Exec.app']), /Specify --app/);
  assert.throws(
    () => parseArguments(['--app', '/Applications/Exec.app', '--architecture', 'x64']),
    /Unsupported macOS architecture/,
  );
});

test('package verification uses only the signed bundle locations', () => {
  const paths = packagePaths('/Applications/Exec.app', 'app-native');
  assert.deepEqual(paths.executables, [
    '/Applications/Exec.app/Contents/MacOS/app-native',
    '/Applications/Exec.app/Contents/MacOS/execd',
    '/Applications/Exec.app/Contents/MacOS/execctl',
    '/Applications/Exec.app/Contents/MacOS/exec-mcp',
    '/Applications/Exec.app/Contents/MacOS/exec-memoryd',
    '/Applications/Exec.app/Contents/MacOS/exec-memory-ingest',
    '/Applications/Exec.app/Contents/Resources/exec-harness/node',
    '/Applications/Exec.app/Contents/Resources/exec-harness/engine/target/release/exec-audiod',
  ]);
  assert.equal(
    paths.harnessEntrypoint,
    '/Applications/Exec.app/Contents/Resources/exec-harness/core/dist/harness-host/main.js',
  );
  assert.equal(
    paths.voiceInputEntrypoint,
    '/Applications/Exec.app/Contents/Resources/exec-harness/core/dist/voice-input/main.js',
  );
  assert.equal(
    paths.engine,
    '/Applications/Exec.app/Contents/Resources/exec-harness/engine/target/release/exec-audiod',
  );
  assert.throws(() => packagePaths('/Applications/Exec.app', '../execd'), /Invalid CFBundleExecutable/);
});

test('daemon lifecycle launches, waits for readiness, and terminates an unsigned fixture', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'execd-package-test-'));
  const daemon = path.join(root, 'execd');
  try {
    await writeFile(daemon, `#!${process.execPath}
setInterval(() => {}, 1_000);
process.on('SIGTERM', () => process.exit(0));
`);
    await chmod(daemon, 0o755);

    await verifyDaemonLifecycle(daemon, {
      waitForReady: async (socketPath, child) => {
        assert.match(socketPath, /execd\.sock$/);
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(child.exitCode, null);
      },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
